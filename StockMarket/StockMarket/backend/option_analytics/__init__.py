"""Option analytics — vendored, pure computation modules (Phase 2B Step 4).

PROVENANCE
----------
These six modules are copied **unchanged** from the team's Option Intelligence
project (``Options-Upgradation``, ``scripts/engine/``) and re-used verbatim, as
agreed in the Phase 2A assessment. They are pure functions over a normalised
option chain:

    chain_analytics.py      per-strike moneyness, intrinsic/time value, POP
    oi_buildup.py           OI build-up classification
    iv_regime.py            IV regime / percentile context
    liquidity_engine.py     strike liquidity scoring
    flow_engine.py          PCR, PCR change, HHI concentration, IV skew
    expected_move_engine.py expected move from IV

Their only imports are ``math``, ``typing`` and ``datetime`` — no database, no
network, no engine object — so vendoring them adds no runtime and no process.

DELIBERATELY NOT VENDORED: ``gex_engine.py``
--------------------------------------------
It imports ``pytz``, which is **not declared** in ``requirements.txt`` (it is
only present transitively through pandas). Shipping it would repeat the
`websockets` manifest defect this project just spent a cycle fixing. If gamma
exposure is needed, add ``pytz`` to the manifest first — a one-line, reviewable
change — and vendor it then.

CONSTRAINTS FOR CALLERS
-----------------------
* Input rows use the field names these modules already expect
  (``strikePrice``, ``optionType``, ``ltp``, ``oi``, ``volume``,
  ``impliedVolatility``, ``delta`` …).
* **Missing values must stay missing.** The modules treat a missing key as 0 in
  some places, so callers must decide what an absent OI means before passing
  the chain in; never map "unknown" to 0.
* Nothing here fabricates data: every function returns what the input supports.
"""
