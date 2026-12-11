# ADR-012: Resting LIMIT Entry Orders

Status: Accepted — implemented, **not deployed**; the schema part needs Alembic `e7c3a9d1b5f2`

## Context

Paper orders always fill at the server's own market price (`PriceMonitorService.resolve_execution_price`);
only TP/SL wait for a price (ADR-004). Users asked for a Limit order next to Market in the Trade panel.
A limit order that only lives in the browser would silently never fire once the tab is closed, so it has to
be a server-side order that survives restarts and uses the same price feed and freshness gates as TP/SL.

## Decision

**API.** `POST /api/trade/place-order` takes optional `order_type` (`MARKET` default | `LIMIT`) and
`limit_price`. MARKET is untouched (same code path, same response keys). New routes:
`GET /api/trade/pending-orders` and `POST /api/trade/cancel-order` (CSRF + auth, 120/min like `trade_router`).
`/ws/user` pushes `order_filled` (`order_type: "LIMIT_ENTRY"`) and `order_expired`.

**Semantics.** LONG fills while the market price is `<=` the limit, SHORT while it is `>=`
(`TradingService.is_limit_marketable`, the same predicate decides an immediate fill at placement and the
engine trigger). A fill is at the **server's market price of that moment**, never the client's: price
improvement over the limit stays with the user. Accepted only while NSE is open. Day order: expires at the
close of the session it was placed in (15:30 IST, or a registered special session's close). At most 20 waiting
orders per user.

**Money (all amounts rounded to 2 dp, always under row locks).**
- Placing a resting order reserves `limit_price * qty` from `virtual_balance` (`Order.locked_amount`,
  ledger row `LIMIT_RESERVE`). That is the most a LONG can pay, so the cash cannot be spent twice.
- Fill (one transaction): claim the order, open the position at the execution price, create the TP/SL rows,
  ledger `LIMIT_RELEASE` (+reserve) then `OPEN` (-price*qty), order -> `EXECUTED` with `position_id` set.
  A SHORT fills at or *above* its limit, so its real cost can exceed the reserve after a gap up: the extra is
  taken from the balance, and when it is not there the order simply keeps waiting.
- Cancel / expiry: ledger `LIMIT_RELEASE` (+reserve), status `CANCELLED` / `EXPIRED`.
- TP/SL are validated against the price the position will enter at (the limit when it waits, the market
  price when it fills at once). A gap through a TP/SL level after the fill is handled by the normal TP/SL
  engine (it fires immediately), exactly as for any position.

**Concurrency.** Fill, cancel and expiry all start with `SELECT ... FOR UPDATE` on the order row and then a
conditional `UPDATE ... SET status=... WHERE id=? AND status='PENDING'` (rowcount must be 1) *before* any
balance is touched; the user row is locked after the order row, never the other way round. The conditional
update also protects a database without row locks (verified with two racing engines: one position, one
settlement; without it two positions were opened for one order). A failed fill rolls back whole and leaves
the order `PENDING` with its funds still reserved. `recover_stuck_orders` puts a limit order found in
`EXECUTING` back to `PENDING` (or `EXECUTED` if it carries a position).

**Engine.** `check_pending_orders` dispatches `LIMIT_ENTRY` to `execute_limit_entry` (the fill itself is
`TradingService.fill_limit_order`; the engine module still never names the position-opening service).
Expiry runs *before* the market-hours guard, because after 15:30 the guard returns early. ADR-011 needs no
change: the execution refcount already counts every `PENDING`/`EXECUTING` order, so a ticker whose only order is
a resting limit stays subscribed. Prices come from the same `PriceProvider` pipeline and freshness gates as TP/SL.

**Idempotency.** `client_order_id` is stored on the order (`UNIQUE(user_id, client_order_id)`); a replay returns
the original order, or the position it later opened. A marketable limit uses `positions.client_order_id` as before.

## Schema and rollout (the part that bites)

`orders.client_order_id` is added by Alembic `e7c3a9d1b5f2` (nullable, unique with `user_id`; idempotent).
It is declared on the **Table** (`models.Order.__table__`, exposed as `models.ORDER_CLIENT_ORDER_ID`) and is
deliberately **not mapped on the ORM class**: a mapped column — even a deferred one — is named by every
`SELECT` and `INSERT` on `orders`, and the deploy here is `git pull; cp; systemctl restart` with no migration
step, so the code running before the migration would have taken TP/SL execution, place-order and open-positions
down (this happened on the dev backend). With the column unmapped everything that existed keeps working on an
unmigrated database; only limit orders are off (`TradingService.limit_orders_ready()` checks the schema, the two
limit routes answer 503, the browser's probe of `pending-orders` keeps the Limit button hidden) and they switch
on by themselves within ~15 s of the migration, without a restart.

## Alternatives considered

- **Browser-side limit orders**: rejected, they never fire with the tab closed.
- **Reserve nothing, check balance at fill**: rejected, the same cash could be committed twice.
- **Reserve a margin buffer for SHORTs**: rejected as over-engineering; the signed settlement plus "keep waiting"
  is simple and never produces a negative balance.
- **Map the column on the ORM class (plain or deferred)**: rejected, see above.
- **Fill at the limit price instead of the market price**: rejected, paper fills are always at the server price.

## Consequences

- Reserved cash leaves `virtual_balance` while an order waits (the Trade panel lists it under "Pending orders").
- Ledger rows `LIMIT_RESERVE` / `LIMIT_RELEASE` are new `transaction_type` values (no UI reads them today).
- `execution_engine.py` must keep not containing the string `open_position` (`test_order_safety_and_router`).

## Rollback

Safe to stop using: cancel/expire releases every reserve. To remove the feature, revert the code; waiting
`LIMIT_ENTRY` rows should be cancelled first (they hold reserved funds). `alembic downgrade` drops only the
idempotency key.

## Related files

- `backend/trade_service.py` — `place_limit_order`, `fill_limit_order`, `cancel_limit_order`, `expire_limit_order`
- `backend/execution_engine.py` — `execute_limit_entry`, `_expire_limit_orders`, `recover_stuck_orders`
- `backend/main.py` — `_place_limit_order`, `get_pending_orders`, `cancel_order`
- `backend/models.py`, `backend/alembic/versions/e7c3a9d1b5f2_add_orders_client_order_id.py`
- `backend/tests/test_limit_orders.py`
- `fronted/js/tool-panels.js` (`renderTrade`, Pending orders), `js/data-service.js` (`D.orders.pending/cancel`), `js/live-feed.js`
- ADR-004 (engine), ADR-011 (execution-pinned subscriptions)
