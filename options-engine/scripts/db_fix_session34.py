#!/usr/bin/env python3
"""
Session 34 DB correction script — expired-contract order cleanup.

Run on the AWS production server:
    python /tmp/db_fix_session34.py

ROOT CAUSE: AngelOne "Invalid Token" silent HTTP-200 failure caused
sc.greeks_chain to go stale with 04-AUG-2026 expired contracts (Aug 5-10).
Engine filled at frozen LTPs (₹39-73) of expired options → immediate SL_HIT
in 8-11 seconds → 29 invalid orders → ₹6,13,405 in invalid losses.

WHAT THIS SCRIPT DOES:
1. Sets pnl=0, pnl_pct=0 on orders 151-179 (all invalid expired-contract fills)
2. Adds back the invalid losses to each user's virtual_balance
3. Updates peak_balance where corrected balance exceeds current peak
4. Prints before/after balances for verification

DRY RUN BY DEFAULT — set APPLY=True to actually commit changes.
"""
import psycopg2
import os

# ── CONFIG ────────────────────────────────────────────────────────────────────
DB_URL = os.environ.get(
    "DATABASE_URL",
    "postgresql://postgres:YOUR_PASSWORD@localhost/options_trading_production",
)
APPLY = False  # Set True to commit changes; False = dry run (read-only)
# ─────────────────────────────────────────────────────────────────────────────

# Orders to zero out (all SL_HIT within 8-11s of fill, expired contracts)
INVALID_ORDER_IDS = list(range(151, 180))  # 151-179 inclusive

# Balance corrections per user (exact invalid losses to add back)
BALANCE_CORRECTIONS = {
    "53caae77": 402184.90,
    "25f56e2e": 117000.00,
    "fe6caf33": 73963.50,
    "3dabb35b": 20256.60,
}

# ─────────────────────────────────────────────────────────────────────────────


def run():
    conn = psycopg2.connect(DB_URL)
    conn.autocommit = False
    cur = conn.cursor()

    print(f"\n{'='*60}")
    print(f"SESSION 34 DB CORRECTION — {'DRY RUN' if not APPLY else 'APPLYING'}")
    print(f"{'='*60}\n")

    # 1. Show current state of the 29 invalid orders
    print("STEP 1: Current state of invalid orders 151-179")
    cur.execute(
        """
        SELECT id, user_id, symbol, signal_direction,
               fill_price, exit_price, lots, lotsize,
               pnl, pnl_pct, exit_reason,
               EXTRACT(EPOCH FROM (closed_at - filled_at)) AS hold_secs
        FROM paper_orders
        WHERE id = ANY(%s)
        ORDER BY id
        """,
        (INVALID_ORDER_IDS,),
    )
    rows = cur.fetchall()
    if not rows:
        print("  ERROR: No rows found for IDs 151-179. Verify the order IDs.")
        conn.close()
        return

    print(f"  Found {len(rows)} orders:")
    for r in rows:
        uid_short = r[1][:8] if r[1] else "?"
        print(
            f"  id={r[0]:3d} user={uid_short} {r[2]} {r[3]:8s}"
            f"  fill=₹{r[4]:6.2f} exit=₹{r[5]:6.2f}"
            f"  pnl=₹{r[8]:9.2f}  hold={r[11]:.0f}s  reason={r[10]}"
        )

    # 2. Show current balances
    print("\nSTEP 2: Current account balances")
    uid_list = list(BALANCE_CORRECTIONS.keys())
    cur.execute(
        """
        SELECT user_id, virtual_balance, peak_balance
        FROM paper_trading_accounts
        WHERE LEFT(user_id::text, 8) = ANY(%s)
        ORDER BY user_id
        """,
        ([u[:8] for u in uid_list],),
    )
    acct_rows = cur.fetchall()
    acct_map = {}  # full_uid -> row
    for r in acct_rows:
        short = r[0][:8]
        acct_map[short] = r
        correction = BALANCE_CORRECTIONS.get(short, 0)
        new_bal = r[1] + correction
        new_peak = max(r[2], new_bal)
        print(
            f"  user={short}  balance=₹{r[1]:12.2f}  peak=₹{r[2]:12.2f}"
            f"  correction=+₹{correction:10.2f}"
            f"  → new_balance=₹{new_bal:12.2f}  new_peak=₹{new_peak:12.2f}"
        )

    # 3. Verify expected order count
    print(f"\nSTEP 3: Validation")
    cur.execute(
        "SELECT COUNT(*) FROM paper_orders WHERE id = ANY(%s) AND status = 'complete'",
        (INVALID_ORDER_IDS,),
    )
    complete_count = cur.fetchone()[0]
    print(f"  Complete orders in range: {complete_count} of {len(INVALID_ORDER_IDS)} expected")

    cur.execute(
        "SELECT COUNT(*) FROM paper_orders WHERE id = ANY(%s) AND exit_reason = 'SL_HIT'",
        (INVALID_ORDER_IDS,),
    )
    sl_count = cur.fetchone()[0]
    print(f"  SL_HIT exits in range: {sl_count} (expected ~29)")

    cur.execute(
        "SELECT COUNT(*) FROM paper_orders WHERE id = ANY(%s) AND pnl < -1000",
        (INVALID_ORDER_IDS,),
    )
    big_loss_count = cur.fetchone()[0]
    print(f"  Orders with pnl < -₹1000: {big_loss_count} (all should be losses)")

    if not APPLY:
        print(f"\n{'='*60}")
        print("DRY RUN COMPLETE — no changes made.")
        print("Set APPLY=True and re-run to commit corrections.")
        print(f"{'='*60}\n")
        conn.close()
        return

    # 4. Apply changes
    print("\nSTEP 4: Applying corrections...")

    # Zero out pnl/pnl_pct on all 29 orders
    cur.execute(
        """
        UPDATE paper_orders
        SET pnl = 0, pnl_pct = 0
        WHERE id = ANY(%s)
        """,
        (INVALID_ORDER_IDS,),
    )
    print(f"  Zeroed pnl/pnl_pct on {cur.rowcount} orders.")

    # Correct balances for each user
    for short_uid, correction in BALANCE_CORRECTIONS.items():
        cur.execute(
            """
            UPDATE paper_trading_accounts
            SET
                virtual_balance = virtual_balance + %s,
                peak_balance    = GREATEST(peak_balance, virtual_balance + %s)
            WHERE LEFT(user_id::text, 8) = %s
            RETURNING user_id, virtual_balance, peak_balance
            """,
            (correction, correction, short_uid),
        )
        result = cur.fetchone()
        if result:
            print(
                f"  user={short_uid}  → new_balance=₹{result[1]:12.2f}"
                f"  new_peak=₹{result[2]:12.2f}"
            )
        else:
            print(f"  WARNING: user={short_uid} not found in paper_trading_accounts")

    conn.commit()
    print("\nCOMMITTED.")

    # 5. Verify final state
    print("\nSTEP 5: Final verification")
    cur.execute(
        "SELECT SUM(pnl) FROM paper_orders WHERE id = ANY(%s)",
        (INVALID_ORDER_IDS,),
    )
    total_pnl = cur.fetchone()[0]
    print(f"  Total pnl for orders 151-179: ₹{total_pnl:.2f} (expected 0.00)")

    cur.execute(
        """
        SELECT user_id, virtual_balance, peak_balance
        FROM paper_trading_accounts
        WHERE LEFT(user_id::text, 8) = ANY(%s)
        ORDER BY user_id
        """,
        ([u[:8] for u in uid_list],),
    )
    for r in cur.fetchall():
        print(f"  user={r[0][:8]}  balance=₹{r[1]:12.2f}  peak=₹{r[2]:12.2f}")

    print(f"\n{'='*60}")
    print("SESSION 34 DB CORRECTION COMPLETE")
    print(f"{'='*60}\n")
    conn.close()


if __name__ == "__main__":
    run()
