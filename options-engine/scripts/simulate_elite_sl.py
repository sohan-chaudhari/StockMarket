from src.strategies.risk_manager import RiskManager


def test_elite_sl():
    rm = RiskManager(take_profit_pct=50, trailing_sl_pct=20)

    # ════════════════════════════════════════════════
    # TIER 1: Initial Entry (1 Layer)
    # ════════════════════════════════════════════════
    layers = [{"price": 100, "weight": 0.4}]
    structure_sl = 92  # 8 points away
    current_price = 95

    # Check: SL should be 92 (Structure is tighter than 35% drop which is 65)
    exit_data = rm.check_exit(
        100, current_price, 100, logical_sl=structure_sl, filled_layers=layers
    )
    print(
        f"TIER 1 (Price {current_price}, SL {structure_sl}): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    current_price = 91  # Hits Structure SL
    exit_data = rm.check_exit(
        100, current_price, 100, logical_sl=structure_sl, filled_layers=layers
    )
    print(
        f"TIER 1 (Price {current_price}, SL {structure_sl}): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    # ════════════════════════════════════════════════
    # TIER 2: Pullback Filled (2 Layers)
    # ════════════════════════════════════════════════
    layers = [{"price": 100, "weight": 0.4}, {"price": 90, "weight": 0.4}]
    # Avg price: 95
    # SL should move to Layer 1 entry: 100
    current_price = 101  # Above both
    exit_data = rm.check_exit(95, current_price, 101, logical_sl=92, filled_layers=layers)
    print(
        f"\nTIER 2 (Price {current_price}, Avg 95): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    current_price = 98  # Below L1 entry (100)
    exit_data = rm.check_exit(95, current_price, 101, logical_sl=92, filled_layers=layers)
    print(
        f"TIER 2 (Price {current_price}, SL 100): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    # ════════════════════════════════════════════════
    # TIER 3: Confirmation (3 Layers)
    # ════════════════════════════════════════════════
    layers = [
        {"price": 100, "weight": 0.4},
        {"price": 90, "weight": 0.4},
        {"price": 110, "weight": 0.2},
    ]
    # Avg: 95*0.8 + 110*0.2 = 76 + 22 = 98
    avg_entry = 98

    current_price = 120  # Profit ~22.4% (Below 30% trail trigger)
    exit_data = rm.check_exit(avg_entry, current_price, 120, logical_sl=92, filled_layers=layers)
    print(
        f"\nTIER 3 (Price {current_price}, Avg 98): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    current_price = 135  # Profit ~37.7% (Trigger 20% trail)
    # SL = 135 * 0.8 = 108
    exit_data = rm.check_exit(avg_entry, current_price, 135, logical_sl=92, filled_layers=layers)
    print(
        f"TIER 3 (Price {current_price}, Profit > 30%): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    current_price = 107  # Hits trail (108)
    exit_data = rm.check_exit(avg_entry, current_price, 135, logical_sl=92, filled_layers=layers)
    print(
        f"TIER 3 (Price {current_price}, SL 108): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )

    # ════════════════════════════════════════════════
    # OI OVERRIDE TEST
    # ════════════════════════════════════════════════
    current_price = 130
    exit_data = rm.check_exit(
        avg_entry, current_price, 135, logical_sl=92, filled_layers=layers, oi_drop_pct=-20
    )
    print(
        f"\nOI OVERRIDE (Price {current_price}, Drop -20%): {'EXIT' if exit_data['exit_signal'] else 'HOLD'} - {exit_data['reason']}"
    )


if __name__ == "__main__":
    test_elite_sl()
