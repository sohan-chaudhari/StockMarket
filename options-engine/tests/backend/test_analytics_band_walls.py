"""Phase 6 — analytics correctness: full-chain walls, spot-anchored band, colours.

Failure → fix mapping:
  * test_profile_*        — gex_profile was truncated to 15 strikes (F: walls)
  * test_walls_*          — a wall outside ±7 strikes of spot was unreportable
  * test_band_*           — the chart band was pinned to max pain, not spot
  * test_frontend_*       — Put Wall label used the dark instrument colour and
                             ZoneRuler used an invalid negative height
"""

import inspect
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.engine.gex_engine import _get_gex_profile, compute_all_gex, strike_band

REPO = Path(__file__).parent.parent.parent
FRONTEND = REPO / "frontend" / "src" / "features" / "analytics"


def _chain(spot=23400, put_wall=22600, call_wall=24300):
    strikes = list(range(spot - 20 * 50, spot + 21 * 50, 50))
    chain = []
    for k in strikes:
        for opt in ("CE", "PE"):
            gamma = 0.001
            oi = 1000
            if opt == "CE" and k == call_wall:
                oi = 100_000
            if opt == "PE" and k == put_wall:
                oi = 120_000
            chain.append({
                "strikePrice": k, "optionType": opt, "gamma": gamma,
                "oi": oi, "expiry": "30JUN2027",
            })
    return chain, strikes


class TestGexProfileNotTruncated:
    def test_profile_returns_full_chain(self):
        chain, strikes = _chain()
        profile = _get_gex_profile(chain, 23400, 65)
        assert len(profile) == len(strikes)

    def test_legacy_count_argument_still_works(self):
        chain, _ = _chain()
        profile = _get_gex_profile(chain, 23400, 65, count=15)
        assert len(profile) == 15


class TestWallsFromFullChain:
    def test_walls_outside_the_old_15_strike_window_are_reported(self):
        chain, _ = _chain(put_wall=22600, call_wall=24300)
        out = compute_all_gex(chain, 23400, "NIFTY")
        # 23400 +/- 7 strikes = 23050..23750 — both walls sit outside it.
        assert out["call_wall"] == 24300
        assert out["put_wall"] == 22600

    def test_walls_available_in_payload(self):
        chain, _ = _chain()
        out = compute_all_gex(chain, 23400, "NIFTY")
        assert "call_wall" in out and "put_wall" in out and "band" in out


class TestStrikeBand:
    def test_band_is_centred_on_spot(self):
        chain, _ = _chain()
        rows = _get_gex_profile(chain, 23400, 65)
        band = strike_band(rows, 23400)
        assert band["atm_strike"] == 23400
        assert band["strike_step"] == 50
        assert band["width"] == 7
        # exactly 7 strikes each side
        assert band["lower"] == 23400 - 7 * 50
        assert band["upper"] == 23400 + 7 * 50
        assert len(band["strikes"]) == 15

    def test_band_moves_with_spot(self):
        chain, _ = _chain(spot=23400)
        rows = _get_gex_profile(chain, 23400, 65)
        band = strike_band(rows, 23750)
        assert band["atm_strike"] == 23750
        assert band["lower"] == 23750 - 7 * 50

    def test_band_handles_empty_input(self):
        band = strike_band([], 0)
        assert band["atm_strike"] is None and band["lower"] is None
        assert band["strikes"] == []


class TestPayloadWindow:
    def test_gex_payload_is_atm_plus_minus_7(self):
        chain, _ = _chain(spot=23400)
        out = compute_all_gex(chain, 23400, "NIFTY")
        strikes = [r["strike"] for r in out["gex_profile"]]
        assert strikes == out["band"]["strikes"]
        assert len(strikes) == 15
        assert strikes[7] == 23400          # ATM is the middle row
        assert strikes[0] == 23050 and strikes[-1] == 23750

    def test_window_follows_spot(self):
        chain, _ = _chain(spot=23400)
        out1 = compute_all_gex(chain, 23400, "NIFTY")
        out2 = compute_all_gex(chain, 23700, "NIFTY")
        assert out1["band"]["strikes"] != out2["band"]["strikes"]
        assert out2["band"]["atm_strike"] == 23700
        assert [r["strike"] for r in out2["gex_profile"]] == out2["band"]["strikes"]


class TestOiHeatmapRoute:
    def test_route_exposes_band_and_state(self):
        import scripts.server.routes_analytics as ra

        src = inspect.getsource(ra.get_oi_heatmap)
        assert '"band"' in src
        assert "strike_band" in src


class TestFrontendFixes:
    def _read(self, name):
        return (FRONTEND / name).read_text(encoding="utf-8")

    def test_put_wall_uses_readable_text_colour(self):
        for f in ("sections/GammaExposureSection.jsx", "sections/OIHeatmapSection.jsx",
                  "sections/DeltaExposureSection.jsx", "sections/VannaExposureSection.jsx",
                  "sections/CharmExposureSection.jsx"):
            src = self._read(f)
            assert "instrument-put-text" in src, f
            assert "instrument-call-text" in src, f

    def test_zone_ruler_has_no_negative_height(self):
        src = self._read("ZoneRuler.jsx")
        assert "? 14 : -14" not in src
        assert "STEM" in src

    def test_chart_draws_spot_and_uses_band(self):
        src = self._read("StrikeProfileChart.jsx")
        assert "spotX" in src
        assert "band" in src
        assert "SPOT" in src

    def test_gex_section_passes_band_and_walls(self):
        src = self._read("sections/GammaExposureSection.jsx")
        assert "gex.band" in src
        assert "gex.call_wall" in src
        assert "wallLines" in src
