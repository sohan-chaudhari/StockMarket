#!/bin/bash
# LEVERAGE recovery after the instance went unreachable (2026-11-12).
# Run on the server:   bash recover.sh
# Read-only checks first, then repairs only what is actually broken.

set -u
echo "=============================================================="
echo " 1. IS THE BOX HEALTHY? (memory is the known failure mode)"
echo "=============================================================="
uptime
echo "--- memory ---"
free -m
echo "--- swap in use (MB) ---"
awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print t-f}' /proc/meminfo
echo "--- top 5 by RSS ---"
ps -eo rss,comm --sort=-rss | head -6 | awk '{printf "  %6.0f MB  %s\n", $1/1024, $2}'

echo
echo "=============================================================="
echo " 2. WHY DID IT STOP? (OOM killer)"
echo "=============================================================="
echo "--- kernel OOM events (last boot) ---"
sudo journalctl -k --no-pager 2>/dev/null | grep -iE "out of memory|oom-kill|killed process" | tail -20
echo "--- previous boot tail (unclean shutdown?) ---"
sudo journalctl -b -1 -n 15 --no-pager 2>/dev/null | tail -15
echo "--- disk ---"
df -h / | tail -1

echo
echo "=============================================================="
echo " 3. SERVICES"
echo "=============================================================="
for s in leverage nginx postgresql; do
  printf "  %-12s %s\n" "$s" "$(systemctl is-active $s 2>/dev/null)"
done

echo
echo "=============================================================="
echo " 4. START WHAT IS DOWN"
echo "=============================================================="
systemctl is-active --quiet postgresql || { echo "  starting postgresql"; sudo systemctl start postgresql; sleep 5; }
systemctl is-active --quiet nginx      || { echo "  starting nginx";      sudo systemctl start nginx; }
if ! systemctl is-active --quiet leverage; then
  echo "  starting leverage"
  sudo systemctl start leverage
else
  echo "  leverage already active; sending graceful reload"
  sudo kill -HUP "$(systemctl show leverage.service -p MainPID --value)" 2>/dev/null || true
fi

echo
echo "=== waiting for the app to answer ==="
for i in $(seq 1 60); do
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8000/api/health || true)
  if [ "$c" = "200" ]; then echo "  health 200 after ${i}s"; break; fi
  sleep 1
done

echo
echo "=============================================================="
echo " 5. VERIFY (same checks I use)"
echo "=============================================================="
for u in /api/health /api/market-movers /api/stocks-version /api/auth/me /; do
  printf "  %-24s " "$u"
  curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" --max-time 15 "http://127.0.0.1:8000${u}"
done

echo "  --- ticker chart (must be ~500 bars) ---"
curl -s --max-time 25 "http://127.0.0.1:8000/api/stock-data/intraday/paginated?ticker=SBIN&interval=5m&limit=500" \
 | python3 -c "import json,sys; d=json.load(sys.stdin); print('    SBIN 5m bars =', len(d.get('candles') or []))" 2>/dev/null

echo "  --- option contract, BOTH intervals (the 2026-11-07 fix) ---"
for IV in 5m 1D; do
  printf "    %-3s " "$IV"
  curl -s --max-time 25 "http://127.0.0.1:8000/api/options/candles?symbol=NIFTY09NOV2624500CE&interval=$IV&days=365" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(len(d.get('candles') or []), 'bars')" 2>/dev/null
done

echo "  --- provider slots / throttling ---"
sudo journalctl -u leverage.service --since "10 min ago" --no-pager 2>/dev/null \
 | grep -ciE "exceeding access rate|cooldown" | sed 's/^/    rate-limit lines: /'

echo
echo "=============================================================="
echo " 6. MEMORY GUARD (stops the box freezing again)"
echo "=============================================================="
if ! sudo swapon --show | grep -q .; then
  echo "  no swap -- creating 2 GB swapfile"
  sudo fallocate -l 2G /swapfile 2>/dev/null || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo "  swap enabled"
else
  echo "  swap already present:"
  sudo swapon --show
fi
echo "  swappiness (lower = prefer RAM):"
sysctl vm.swappiness

echo
echo "DONE. If health is 200 and bars are non-zero, the site is serving."
