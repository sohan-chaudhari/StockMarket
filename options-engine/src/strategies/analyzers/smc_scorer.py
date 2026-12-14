def calculate_smc_alignment(smc_data: dict) -> dict:
    smc_alignment_ce = 0
    smc_alignment_pe = 0

    unmit_bull = [
        ob
        for ob in smc_data.get("order_blocks", [])
        if ob["type"] == "BULLISH" and not ob.get("mitigated", False)
    ]
    if unmit_bull:
        smc_alignment_ce += 10
    if smc_data.get("recent_mss_bullish"):
        smc_alignment_ce += 5

    unmit_bear = [
        ob
        for ob in smc_data.get("order_blocks", [])
        if ob["type"] == "BEARISH" and not ob.get("mitigated", False)
    ]
    if unmit_bear:
        smc_alignment_pe += 10
    if smc_data.get("recent_mss_bearish"):
        smc_alignment_pe += 5

    return {
        "smc_alignment_ce": smc_alignment_ce,
        "smc_alignment_pe": smc_alignment_pe,
    }
