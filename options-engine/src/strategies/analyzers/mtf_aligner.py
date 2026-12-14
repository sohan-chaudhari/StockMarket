def calculate_mtf_alignment(regime, df_15m, df_1h, regime_detector):
    """
    Calculate multi-timeframe alignment score based on 5m/15m/1h regime agreement.
    Returns (mtf_score_adjustment, pros, cons).
    """
    mtf_score_adjustment = 0
    pros = []
    cons = []

    if df_15m is not None and not df_15m.empty and df_1h is not None and not df_1h.empty:
        regime_15m = regime_detector.detect_regime(df_15m, timeframe_label="15m").get(
            "regime", "UNKNOWN"
        )
        regime_1h = regime_detector.detect_regime(df_1h, timeframe_label="1h").get(
            "regime", "UNKNOWN"
        )

        if "BULLISH" in regime:
            if "BULLISH" in regime_15m and "BULLISH" in regime_1h:
                mtf_score_adjustment = 15
                pros.append("MTF: 5/15/1H all BULL")
            elif "BULLISH" in regime_15m:
                mtf_score_adjustment = 10
                pros.append("MTF: 5/15 BULL")
            elif "BEARISH" in regime_1h:
                mtf_score_adjustment = -5
                cons.append("Multi-TF Divergence: 5m Positive but 1H Negative")
        elif "BEARISH" in regime:
            if "BEARISH" in regime_15m and "BEARISH" in regime_1h:
                mtf_score_adjustment = 15
                pros.append("MTF: 5/15/1H all BEAR")
            elif "BEARISH" in regime_15m:
                mtf_score_adjustment = 10
                pros.append("MTF: 5/15 BEAR")
            elif "BULLISH" in regime_1h:
                mtf_score_adjustment = -5
                cons.append("Multi-TF Divergence: 5m Negative but 1H Positive")
    elif df_15m is None or df_15m.empty:
        mtf_score_adjustment = 5
        pros.append("MTF: 15m & 1H unavailable, baseline boost (+5)")
    elif df_1h is None or df_1h.empty:
        mtf_score_adjustment = 10
        pros.append("MTF: 1H unavailable, using 5m & 15m only (+10)")

    return mtf_score_adjustment, pros, cons
