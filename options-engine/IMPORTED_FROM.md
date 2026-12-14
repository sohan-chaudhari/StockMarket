# Where this folder came from

`options-engine/` is a snapshot of the option engine project ("Auto-Execution v1.0"),
taken on 2026-12-14 from its git repository at commit **843fc0c**
("Merge branch 'feature/ui-refactor' into main", 2026-12-12).

The code is unchanged from that commit. Its working tree differed from the commit
only in line endings (CRLF), so this snapshot is the code that was actually in use.

## Why a snapshot, not the full git history

Its history contains a 251 MB log file (`backend_err.log`). GitHub rejects files
over 100 MB, so importing the history would make this repository impossible to push.
The full history stays in the original repository.

## Left out on purpose

| Path | Why |
|---|---|
| `.env`, `.env.production` | secrets / environment-specific (`.env.example` is kept) |
| `docs/Fronted/` | 78 MB of UI screenshots |
| `LEVERAGE_Architecture.pptx`, `LEVERAGE_Architecture_Report.docx` | binary documents |
| `test-results/`, `frontend/test-results/`, `tests/load/report.html` | generated output |
| `.claude/` | the original author's local tool settings |

Note: `src/data/*.py` is matched by this project's own `.gitignore` rule `data/`
and was added with `git add -f`; keep force-adding new files there.

## Pulling later changes from the original repository

Changes made there after 843fc0c can be applied here as patches:

```bash
cd "<original repo>"
git format-patch 843fc0c..main -o /tmp/oe-patches
cd <leverage-dev>
git am --directory=options-engine /tmp/oe-patches/*.patch
```

## Databases

- `options` database: the engine's own data (signals, orders, trades, settings). Not merged.
- `workspace` database (read-only, planned): NIFTY/BANKNIFTY 5m bars and
  NIFTYBEES/BANKBEES volume, through PgBouncer on port 5432.
