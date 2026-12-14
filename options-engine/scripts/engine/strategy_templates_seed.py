"""
20 prebuilt strategy templates.

Legs are structural, not tied to literal strikes: `strike_offset_steps` is
the number of strike-grid steps away from the ATM strike (0 = ATM,
+N = N steps OTM on the call side / ITM on the put side, -N = the reverse).
The API resolves offsets against the live chain's actual strike list when a
template is materialized for a specific symbol/expiry/spot.
"""

STRATEGY_TEMPLATES = [
    {"name": "Long Call", "category": "BULLISH", "description": "Buy a call — unlimited upside, loss capped at premium paid.",
     "legs": [{"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1}]},

    {"name": "Long Put", "category": "BEARISH", "description": "Buy a put — large downside profit, loss capped at premium paid.",
     "legs": [{"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1}]},

    {"name": "Covered Call", "category": "NEUTRAL", "description": "Sell an OTM call against an existing long underlying position (assumes the underlying is already held).",
     "legs": [{"side": "SELL", "option_type": "CE", "strike_offset_steps": 2, "quantity_ratio": 1}]},

    {"name": "Bull Call Spread", "category": "BULLISH", "description": "Buy ATM call, sell further OTM call — capped profit and loss, cheaper than a naked long call.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Bear Put Spread", "category": "BEARISH", "description": "Buy ATM put, sell further OTM put — capped profit and loss.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},

    {"name": "Bull Put Spread", "category": "BULLISH", "description": "Sell ATM put, buy further OTM put for protection — net credit, capped risk.",
     "legs": [
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},

    {"name": "Bear Call Spread", "category": "BEARISH", "description": "Sell ATM call, buy further OTM call for protection — net credit, capped risk.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Iron Condor", "category": "NEUTRAL", "description": "Sell an OTM put spread and an OTM call spread — profits if price stays in a range, defined risk both sides.",
     "legs": [
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -6, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 6, "quantity_ratio": 1},
     ]},

    {"name": "Iron Butterfly", "category": "NEUTRAL", "description": "Sell an ATM straddle, buy protective wings — higher credit than an Iron Condor, narrower profit zone.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},

    {"name": "Long Straddle", "category": "HIGH_IV", "description": "Buy ATM call and put — profits from a big move in either direction, loses if price stays flat.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
     ]},

    {"name": "Long Strangle", "category": "HIGH_IV", "description": "Buy OTM call and put — cheaper than a straddle, needs a bigger move to profit.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
     ]},

    {"name": "Short Straddle", "category": "LOW_IV", "description": "Sell ATM call and put — profits if price stays near the strike, unlimited risk both directions.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
     ]},

    {"name": "Short Strangle", "category": "LOW_IV", "description": "Sell OTM call and put — wider profit zone than a short straddle, still unlimited risk.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
     ]},

    {"name": "Call Ratio Spread", "category": "BULLISH", "description": "Buy 1 ATM call, sell 2 further OTM calls — net credit or low cost, capped profit, unlimited risk above the short strikes.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 2},
     ]},

    {"name": "Jade Lizard", "category": "NEUTRAL", "description": "Sell an OTM put, sell an OTM call spread — net credit with no upside risk if structured so credit exceeds the call spread width.",
     "legs": [
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 6, "quantity_ratio": 1},
     ]},

    {"name": "Synthetic Long Future", "category": "BULLISH", "description": "Buy ATM call, sell ATM put — mimics a long futures position using options.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
     ]},

    {"name": "Synthetic Short Future", "category": "BEARISH", "description": "Sell ATM call, buy ATM put — mimics a short futures position using options.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
     ]},

    {"name": "Long Call Butterfly", "category": "LOW_IV", "description": "Buy ITM call, sell 2 ATM calls, buy OTM call — low cost, profits if price pins near the middle strike.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": -4, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 2},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Long Call Condor", "category": "LOW_IV", "description": "Wider version of a butterfly using 4 different call strikes — profits over a broader range than a butterfly.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": -4, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": -1, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 1, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Reverse Iron Condor", "category": "HIGH_IV", "description": "Buy an OTM put spread and an OTM call spread — net debit, profits from a big move outside the strikes, opposite of an Iron Condor.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -6, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 6, "quantity_ratio": 1},
     ]},

    {"name": "Naked Short Put", "category": "BULLISH", "description": "Sell an ATM put — collects premium, obligated to buy the underlying at the strike if assigned. Unlimited-ish downside risk (bounded by strike), no upside cap needed since it's short one leg.",
     "legs": [{"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1}]},

    {"name": "Naked Short Call", "category": "BEARISH", "description": "Sell an ATM call — collects premium, unlimited risk if the underlying rallies hard. Aggressive bearish/income play.",
     "legs": [{"side": "SELL", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1}]},

    {"name": "Call Ratio Back Spread", "category": "BULLISH", "description": "Sell 1 near OTM call, buy 2 further OTM calls — net credit or low cost, unlimited profit above the long strikes, limited risk.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 2, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 5, "quantity_ratio": 2},
     ]},

    {"name": "Put Ratio Back Spread", "category": "BEARISH", "description": "Sell 1 near OTM put, buy 2 further OTM puts — net credit or low cost, large profit on a big down move, limited risk.",
     "legs": [
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -2, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -5, "quantity_ratio": 2},
     ]},

    {"name": "Bull Condor", "category": "BULLISH", "description": "Call condor with all four strikes shifted above spot — profits if price rallies into a defined upper range rather than pinning at ATM.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 5, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 8, "quantity_ratio": 1},
     ]},

    {"name": "Bear Condor", "category": "BEARISH", "description": "Put condor with all four strikes shifted below spot — profits if price falls into a defined lower range rather than pinning at ATM.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -5, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -8, "quantity_ratio": 1},
     ]},

    {"name": "Bull Butterfly", "category": "BULLISH", "description": "Call butterfly centered above spot — low-cost bet that price rallies to and pins near a specific higher strike.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 2, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 5, "quantity_ratio": 2},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 8, "quantity_ratio": 1},
     ]},

    {"name": "Bear Butterfly", "category": "BEARISH", "description": "Put butterfly centered below spot — low-cost bet that price falls to and pins near a specific lower strike.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -2, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -5, "quantity_ratio": 2},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -8, "quantity_ratio": 1},
     ]},

    {"name": "Range Forward", "category": "BULLISH", "description": "Buy an OTM call, sell an OTM put (risk reversal) — near-zero-cost directional bet that mimics a long future between the two strikes.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
     ]},

    {"name": "Bear Range Forward", "category": "BEARISH", "description": "Sell an OTM call, buy an OTM put (reverse risk reversal) — near-zero-cost bearish directional bet.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 3, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -3, "quantity_ratio": 1},
     ]},

    {"name": "Box Spread", "category": "NEUTRAL", "description": "Synthetic long future at one strike plus synthetic short future at another — locks in a fixed value regardless of price movement, a near risk-free arbitrage/financing play when mispriced.",
     "legs": [
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Protective Put", "category": "NEUTRAL", "description": "Buy an OTM put against an existing long underlying position (assumes the underlying is already held) — caps downside like insurance.",
     "legs": [{"side": "BUY", "option_type": "PE", "strike_offset_steps": -2, "quantity_ratio": 1}]},

    {"name": "Put Ratio Spread", "category": "BEARISH", "description": "Buy 1 ATM put, sell 2 further OTM puts — net credit or low cost, capped profit, unlimited risk below the short strikes.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 2},
     ]},

    {"name": "Long Put Butterfly", "category": "LOW_IV", "description": "Buy ITM put, sell 2 ATM puts, buy OTM put — put-side mirror of the Long Call Butterfly, same payoff shape, profits if price pins near the middle strike.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 4, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 2},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},

    {"name": "Long Put Condor", "category": "LOW_IV", "description": "Wider version of the Long Put Butterfly using 4 different put strikes — profits over a broader range.",
     "legs": [
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 4, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 1, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -1, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},

    {"name": "Short Call Condor", "category": "HIGH_IV", "description": "Opposite of the Long Call Condor — sell the wings, buy the middle strikes — net credit, profits from a big move outside the range.",
     "legs": [
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": -4, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": -1, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "CE", "strike_offset_steps": 1, "quantity_ratio": 1},
         {"side": "SELL", "option_type": "CE", "strike_offset_steps": 4, "quantity_ratio": 1},
     ]},

    {"name": "Short Put Butterfly", "category": "HIGH_IV", "description": "Opposite of the Long Put Butterfly — sell the wings, buy 2 at the middle strike — net credit, profits from a big move away from the middle strike.",
     "legs": [
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": 4, "quantity_ratio": 1},
         {"side": "BUY", "option_type": "PE", "strike_offset_steps": 0, "quantity_ratio": 2},
         {"side": "SELL", "option_type": "PE", "strike_offset_steps": -4, "quantity_ratio": 1},
     ]},
]

# NOT built: "Long Calendar with Calls/Puts", "Calendar Spread", "Diagonal
# Spread" — these require legs at TWO different expiries (the payoff comes
# from time-decay differential between a near and far leg at the same or
# different strikes). materialize_template()/analyze_strategy() operate on
# a single already-fetched chain (one expiry) end to end; representing a
# calendar/diagonal correctly needs fetching two expiry chains and a payoff
# model that accounts for the near leg's remaining time value at the far
# leg's expiry date, which this engine does not do. Faking it with two
# same-expiry legs would produce a strategy that LOOKS like a calendar in
# the UI but has wrong (misleading) payoff/greeks numbers, so it's left out
# rather than built wrong.
