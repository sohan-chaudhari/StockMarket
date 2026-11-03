# Instrument master — manual development refresh

Applies to: `backend/instruments_cache.json`, the NFO/NSE instrument master that
`option_instruments.py` (and `angelone_service.py`) read.

**This is a manual procedure. There is no automatic download in development, and
it must not be added without a separate, explicit decision.**

---

## 1. Why this document exists

A file's modification time is **not** evidence that the data inside it is
current.

* `git checkout`, `git clone`, `cp`, `scp` and unzip all set the destination
  file's mtime to the moment of the copy.
* The copy of `instruments_cache.json` committed to this repository is a
  **historical snapshot**. After a fresh clone it reports an age of under an
  hour while its contents are weeks old.

Measured on 2026-11-01 against the committed copy:

```
master file age (mtime)   : 0.90 h     -> reported "fresh"
NIFTY     nearest expiry  : 2026-12-29 -> gap 58 days (limit 10)
BANKNIFTY nearest expiry  : 2026-12-29 -> gap 58 days (limit 40)
```

NIFTY has weekly expiries, so a 58-day gap is impossible for current data. The
file is fresh; the **content** is stale.

Because of this, freshness has two independent signals:

| Signal | Function | Answers |
|---|---|---|
| File age | `master_freshness()` | "how long since this was verified/copied?" |
| Content | `evaluate_content_freshness()` | "is the expiry ladder internally plausible?" |
| Combined | `freshness_report()` | both, plus `stale_reason` |

---

## 2. The `.master_fetched_at` sidecar

Beside the master, keep a one-line sidecar:

```
backend/instruments_cache.json
backend/instruments_cache.json.master_fetched_at
```

The sidecar contains a single **ISO-8601 timestamp with an offset**, recording
when the master was *verified current* — not when it was copied:

```
2026-11-01T08:05:00+05:30
```

Rules:

* Written **by hand** (or by the refresh script) immediately after a verified
  refresh.
* When present **and valid**, `age_hours` / `is_stale` use it in preference to
  mtime, and `age_source` reports `"sidecar"`.

**Fallback rules — invalid, empty and future-dated sidecars.** The sidecar is
untrusted input, so any of these falls back to the file mtime and reports the
problem instead of silently trusting it:

| Sidecar state | `age_source` | `sidecar_error` | Age used |
|---|---|---|---|
| Absent | `"mtime"` | `null` | file mtime |
| Valid ISO-8601, in the past | `"sidecar"` | `null` | sidecar timestamp |
| Empty file | `"mtime"` | `"sidecar is empty"` | file mtime |
| Not ISO-8601 | `"mtime"` | `"sidecar is not ISO-8601: …"` | file mtime |
| **Future-dated** (> 5 min clock skew) | `"mtime"` | `"sidecar timestamp is in the future: …"` | file mtime |
| Unreadable (permissions) | `"mtime"` | `"sidecar unreadable: …"` | file mtime |

A **future-dated** sidecar is rejected deliberately: trusting it produces a
negative age, which reads as "fresher than fresh" and would let a typo or a
clock error masquerade as proof of currency. A 5-minute tolerance absorbs
ordinary clock skew between machines; anything beyond that is treated as a
mistake. The rejection is never silent — it is reported through
`sidecar_error`, and the conservative mtime-based age is used instead.

Consumers should therefore read `age_source` when they need to know *what* the
age means ("verified N hours ago" vs "this file was copied N hours ago"), and
surface a non-null `sidecar_error` as a maintenance warning.

* Keep it **untracked**. `*.master_fetched_at` is already listed in the
  repository `.gitignore`; a committed sidecar would be as misleading as a
  committed mtime.

---

## 3. Manual refresh procedure (no credentials required)

The master is a public, unauthenticated static file served by the broker's CDN.
Nothing about obtaining it requires an Angel One login, a session, an API key or
any production credential — and **no step here performs a provider call from
this repository.**

### Option A — copy from a machine that already holds a current master (recommended)

```bash
# from the machine that has a verified-current copy
scp instruments_cache.json \
    ubuntu@<dev-host>:/path/to/leverage-dev/StockMarket/StockMarket/backend/

# then write the sidecar on the dev machine, with the time of the COPY
python - <<'PY'
from datetime import datetime, timezone, timedelta
path = "StockMarket/StockMarket/backend/instruments_cache.json"
ist = timezone(timedelta(hours=5, minutes=30))
with open(path + ".master_fetched_at", "w", encoding="utf-8") as fh:
    fh.write(datetime.now(ist).isoformat(timespec="seconds") + "\n")
PY
```

### Option B — copy the file only

If the sidecar cannot be written, copy the file and accept `age_source: "mtime"`.
Then rely on the **content** check, which still catches stale data:

```bash
python -c "
import sys; sys.path.insert(0, 'StockMarket/StockMarket/backend')
import option_instruments as oi, json
print(json.dumps(oi.freshness_report(), indent=2, default=str))
"
```

### Option C — no network at all

Develop against the committed snapshot. Charts and chain logic work; the
expiries shown will be old. `freshness_report()` will report
`is_content_stale: true`, and any Phase 1 UI must surface that rather than
presenting the dates as current.

---

## 4. Verifying a refresh

Run this after any refresh. It performs **no network calls**:

```bash
cd StockMarket/StockMarket/backend
python -c "
import sys; sys.path.insert(0, '.')
import json, option_instruments as oi
print(json.dumps(oi.freshness_report(), indent=2, default=str))
"
```

Expected for a **current** master on a normal trading day:

```json
{
  "is_file_age_stale": false,
  "is_content_stale": false,
  "stale_reason": null,
  "usable": true,
  "content": {
    "underlyings": {
      "NIFTY": { "gap_days": 2, "max_gap_days": 10, "is_suspicious": false },
      "BANKNIFTY": { "gap_days": 23, "max_gap_days": 40, "is_suspicious": false }
    }
  }
}
```

Then confirm the contract resolution still works:

```bash
python -c "
import sys; sys.path.insert(0, '.')
import option_instruments as oi
m = oi.get_master()
print(len(m), 'contracts')
print(m.next_expiry('NIFTY'), m.next_expiry('BANKNIFTY'))
"
```

---

## 5. Thresholds

Configurable by environment variable, read at import:

| Variable | Default | Meaning |
|---|---|---|
| `OPTION_MASTER_MAX_AGE_HOURS` | `96` | File-age limit. 96 h tolerates a long weekend (Fri 08:00 → Mon 08:00 = 72 h) plus a holiday. |
| `OPTION_MAX_GAP_DAYS_NIFTY` | `10` | Max days from today to NIFTY's nearest live expiry (weekly cadence; allows a holiday-shifted week). |
| `OPTION_MAX_GAP_DAYS_BANKNIFTY` | `40` | Max days to BANKNIFTY's nearest live expiry (monthly cadence; allows a long month). |
| `OPTION_MAX_GAP_DAYS_UNKNOWN` | `45` | Applied to any underlying not listed above. |

Per-call overrides are available without touching the environment:
`evaluate_content_freshness(master, max_gap_days={"NIFTY": 7})`,
`stats(max_age_hours=6)`, `freshness_report(max_age_hours=6)`.

**Thresholds are validation bounds, not expiry sources.** The code never
computes, shifts, interpolates or substitutes an expiry; it only compares what
the master already says against an upper bound.

---

## 6. What NOT to do

* **Do not** add an automatic download to startup, a scheduler, a cron job or a
  request path.
* **Do not** authenticate to Angel One to fetch the master — it needs no
  credentials, and a login from a development machine competes with the live
  feed for the single production account.
* **Do not** commit a refreshed master or a sidecar by accident (38 MB file; and
  a committed sidecar is as misleading as a committed mtime).
* **Do not** treat `git checkout` mtime, or a copy's mtime, as proof of
  freshness.
* **Do not** hand-edit expiries, strikes or tokens inside the master.
* **Do not** touch `/opt/leverage` or anything on the production host as part
  of a development refresh.

---

## 7. Checklist

- [ ] Master copied from a verified source (not downloaded by this repo)
- [ ] Contract count sane (`get_master()` — expect thousands, not zero)
- [ ] `freshness_report()` → `usable: true`
- [ ] `is_content_stale` is `false`, or the staleness is understood and will be
      surfaced in the UI
- [ ] `.master_fetched_at` written, untracked, and in the past (not a future
      timestamp)
- [ ] `git status` shows no unintended changes to tracked files
