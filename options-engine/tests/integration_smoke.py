"""
integration_smoke.py — End-to-end pipeline integration smoke test.
Market-hours agnostic (works when closed).
"""
import sys, time, threading, json
sys.path.insert(0, '.')
import pandas as pd
import pytz
from datetime import datetime, timedelta
from scripts.engine.data_cache import DataCache

IST = pytz.timezone('Asia/Kolkata')

def run():
    cache = DataCache()
    sc = cache.symbols['NIFTY']
    bn = cache.symbols['BANKNIFTY']

    now = datetime.now().replace(second=0, microsecond=0)
    now = now.replace(minute=(now.minute // 5) * 5)

    rows_n, rows_b = [], []
    for i in range(10):
        t = now - timedelta(minutes=5 * (10 - i))
        rows_n.append({'time': t, 'open': 23300+i, 'high': 23310+i,
                       'low': 23290+i, 'close': 23305+i, 'volume': 1000})
        rows_b.append({'time': t, 'open': 49800+i, 'high': 49850+i,
                       'low': 49750+i, 'close': 49820+i, 'volume': 800})

    # The seed loop: close = 49820+i for i in [0..9], so last close = 49820+9 = 49829
    expected_bn_close = 49820 + (10 - 1)  # 49829
    sc.ohlc = pd.DataFrame(rows_n)
    bn.ohlc = pd.DataFrame(rows_b)
    sc.spot_ltp = 23309.0
    bn.spot_ltp = 49828.0

    failures = []

    # ── Stage 1: In-bar tick, per-symbol isolation ─────────────────────
    print("--- Stage 1: In-bar NIFTY tick + symbol isolation ---")
    cache._sse_events['NIFTY'].clear()
    cache._sse_events['BANKNIFTY'].clear()

    with cache.lock:
        sc.spot_ltp = 23315.0
        cache.update_live_candle('99926000', 23315.0, is_index=True, symbol='NIFTY')
    cache.set_sse_event('NIFTY')

    nifty_fired  = cache._sse_events['NIFTY'].is_set()
    bn_fired     = cache._sse_events['BANKNIFTY'].is_set()
    nifty_close  = float(sc.ohlc['close'].iloc[-1])
    bn_close     = float(bn.ohlc['close'].iloc[-1])

    print(f"  NIFTY event fired:     {nifty_fired}   (expected: True)")
    print(f"  BANKNIFTY event fired: {bn_fired}  (expected: False)")
    print(f"  NIFTY close:           {nifty_close}  (expected: 23315.0)")
    print(f"  BANKNIFTY close:       {bn_close}  (expected: {expected_bn_close}  [unchanged])")

    if not nifty_fired:   failures.append("S1: NIFTY event not fired")
    if bn_fired:          failures.append("S1: BANKNIFTY event incorrectly fired")
    if nifty_close != 23315.0:         failures.append(f"S1: NIFTY close wrong: {nifty_close}")
    if bn_close != expected_bn_close:  failures.append(f"S1: BANKNIFTY close changed: {bn_close}")

    # ── Stage 2: New bar transition / open-price fix ──────────────────
    print()
    print("--- Stage 2: New bar creation, gap-up open ---")
    sc.ohlc.at[len(sc.ohlc)-1, 'time'] -= timedelta(minutes=6)
    prev_close = float(sc.ohlc['close'].iloc[-1])
    n_before   = len(sc.ohlc)
    first_tick = 23400.0   # gap up

    with cache.lock:
        sc.spot_ltp = first_tick
        cache.update_live_candle('99926000', first_tick, is_index=True, symbol='NIFTY')
    cache.set_sse_event('NIFTY')

    new_bar = sc.ohlc.iloc[-1]
    new_open  = float(new_bar['open'])
    new_close = float(new_bar['close'])
    new_vol   = int(new_bar['volume'])
    new_bars  = len(sc.ohlc) == n_before + 1

    print(f"  New bar created:  {new_bars}  (expected: True)")
    print(f"  New bar OPEN:     {new_open}  (expected: {first_tick}  [NOT prev_close={prev_close}])")
    print(f"  New bar CLOSE:    {new_close}  (expected: {first_tick})")
    print(f"  New bar VOLUME:   {new_vol}  (expected: 0)")

    if not new_bars:          failures.append("S2: New bar not created")
    if new_open != first_tick:  failures.append(f"S2: open={new_open} != first_tick={first_tick}")
    if new_open == prev_close:  failures.append(f"S2: REGRESSION open=prev_close={prev_close}")
    if new_close != first_tick: failures.append(f"S2: close wrong: {new_close}")
    if new_vol != 0:            failures.append(f"S2: volume inherited prev bar: {new_vol}")

    # ── Stage 3: SSE consumer wakeup latency ─────────────────────────
    print()
    print("--- Stage 3: SSE wakeup latency ---")
    cache._sse_events['NIFTY'].clear()
    wakeup_ms_box = [None]

    def _consumer():
        t0 = time.monotonic()
        fired = cache._sse_events['NIFTY'].wait(timeout=1.0)
        if fired:
            wakeup_ms_box[0] = (time.monotonic() - t0) * 1000

    t = threading.Thread(target=_consumer)
    t.start()
    time.sleep(0.075)  # 75ms artificial delay
    cache.set_sse_event('NIFTY')
    t.join(timeout=2)

    wms = wakeup_ms_box[0]
    print(f"  Wakeup latency:   {wms:.1f}ms  (max budget: 300ms)")
    print(f"  Latency OK:       {wms is not None and wms < 300}")

    if wms is None:    failures.append("S3: SSE event never fired")
    elif wms >= 300:   failures.append(f"S3: latency {wms:.0f}ms > 300ms budget")

    # ── Stage 4: SSE payload JSON format ─────────────────────────────
    print()
    print("--- Stage 4: SSE payload JSON format ---")
    with cache.lock:
        _last = sc.ohlc.iloc[-1]
        _ts = pd.to_datetime(_last['time'])
        if _ts.tzinfo is None:
            _ts = _ts.tz_localize('Asia/Kolkata')
        candle = {
            'time':   _ts.isoformat(),
            'open':   float(_last['open']),
            'high':   float(_last['high']),
            'low':    float(_last['low']),
            'close':  float(_last['close']),
            'volume': int(_last['volume']),
        }
        payload = {'price': sc.spot_ltp, 'symbol': 'NIFTY', 'candle': candle}

    raw    = json.dumps(payload, default=str)
    parsed = json.loads(raw)
    is_ist = '+05:30' in parsed['candle']['time']
    print(f"  JSON serializable: True")
    print(f"  symbol:            {parsed['symbol']}")
    print(f"  price:             {parsed['price']}")
    print(f"  candle.time:       {parsed['candle']['time']}  (IST: {is_ist})")
    print(f"  candle.open:       {parsed['candle']['open']}")
    print(f"  candle.close:      {parsed['candle']['close']}")

    if not is_ist:          failures.append("S4: timestamp not IST-aware")
    if parsed['price'] != first_tick: failures.append(f"S4: price={parsed['price']} != {first_tick}")

    # ── Stage 5: BANKNIFTY isolation end-to-end ──────────────────────
    print()
    print("--- Stage 5: BANKNIFTY independent stream ---")
    cache._sse_events['NIFTY'].clear()
    cache._sse_events['BANKNIFTY'].clear()

    with cache.lock:
        bn.spot_ltp = 49950.0
        cache.update_live_candle('99919000', 49950.0, is_index=True, symbol='BANKNIFTY')
    cache.set_sse_event('BANKNIFTY')

    bn_ev_set  = cache._sse_events['BANKNIFTY'].is_set()
    nifty_ok   = not cache._sse_events['NIFTY'].is_set()
    bn_ltp     = bn.spot_ltp
    nifty_ltp  = sc.spot_ltp

    print(f"  BANKNIFTY event:   {bn_ev_set}  (expected: True)")
    print(f"  NIFTY event quiet: {nifty_ok}  (expected: True)")
    print(f"  BANKNIFTY LTP:     {bn_ltp}  (expected: 49950.0)")
    print(f"  NIFTY LTP:         {nifty_ltp}  (unchanged: {nifty_ltp == first_tick})")

    if not bn_ev_set:  failures.append("S5: BANKNIFTY event not set")
    if not nifty_ok:   failures.append("S5: NIFTY event incorrectly woken")
    if bn_ltp != 49950.0: failures.append(f"S5: BANKNIFTY LTP wrong: {bn_ltp}")

    # ── Summary ───────────────────────────────────────────────────────
    print()
    print("=" * 65)
    if failures:
        print(f"  FAILED — {len(failures)} issue(s):")
        for f in failures:
            print(f"    [X] {f}")
        sys.exit(1)
    else:
        print("  ALL 5 INTEGRATION STAGES PASSED")
        print("  Pipeline is confirmed working correctly.")
    print("=" * 65)

if __name__ == '__main__':
    run()
