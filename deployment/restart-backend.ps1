# restart-backend.ps1 — restart LEVERAGE's backend over SSH from this laptop.
#
#   .\restart-backend.ps1 -Ip 54.153.203.181
#   .\restart-backend.ps1 -Ip 13.55.x.x -Upload    # also push recover.sh and run it
#
# Graceful reload (kill -HUP) is used by default: a hard `systemctl restart`
# leaves a ~15 s window of nginx 502 and "Not logged in" broker errors.

param(
  [Parameter(Mandatory = $true)][string]$Ip,
  [string]$Key = "$env:TEMP\oc_ssh\sydney.pem",
  [switch]$Upload,
  [switch]$Hard
)

if (-not (Test-Path $Key)) { throw "SSH key not found: $Key" }

Write-Host "`n=== 1. is the host up? ===" -ForegroundColor Cyan
$tcp = Test-NetConnection -ComputerName $Ip -Port 22 -InformationLevel Quiet -WarningAction SilentlyContinue
if (-not $tcp) {
  Write-Host "  port 22 CLOSED on $Ip" -ForegroundColor Red
  Write-Host "  The instance is stopped/frozen, or it has a NEW public IP." -ForegroundColor Yellow
  Write-Host "  Nothing can be restarted over SSH until it is running." -ForegroundColor Yellow
  exit 1
}
Write-Host "  port 22 open" -ForegroundColor Green

Write-Host "`n=== 2. backend state ===" -ForegroundColor Cyan
$remote = @'
echo "  active: $(systemctl is-active leverage)"
echo "  uptime: $(uptime -p)"
echo "  mem: $(free -m | awk '/Mem:/{print $7" MB available"}')"
echo "  swap in use: $(awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print t-f" MB"}' /proc/meminfo)"
'@
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remote))
ssh -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=no "ubuntu@$Ip" "echo $b64 | base64 -d | bash"

if ($Upload) {
  Write-Host "`n=== 3. upload + run recover.sh ===" -ForegroundColor Cyan
  $local = Join-Path (Split-Path $PSScriptRoot -Parent) "recover.sh"
  if (-not (Test-Path $local)) { $local = "C:\Users\sohan\Desktop\leverage-dev\recover.sh" }
  if (Test-Path $local) {
    scp -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=no $local "ubuntu@${Ip}:/tmp/recover.sh"
    ssh -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=no "ubuntu@$Ip" "bash /tmp/recover.sh"
  } else {
    Write-Host "  recover.sh not found locally" -ForegroundColor Yellow
  }
  exit 0
}

Write-Host "`n=== 3. reload ===" -ForegroundColor Cyan
if ($Hard) {
  ssh -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=no "ubuntu@$Ip" "sudo systemctl restart leverage"
} else {
  ssh -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=no "ubuntu@$Ip" "sudo kill -HUP `$(systemctl show leverage.service -p MainPID --value)"
}

Write-Host "`n=== 4. wait for health ===" -ForegroundColor Cyan
for ($i = 1; $i -le 45; $i++) {
  $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 3 "http://${Ip}:8000/api/health"
  if ($code -eq "200") { Write-Host "  health 200 after ${i}s" -ForegroundColor Green; break }
  Start-Sleep -Seconds 1
}

Write-Host "`n=== 5. verify (local, no DNS needed) ===" -ForegroundColor Cyan
foreach ($u in @("/api/health", "/api/market-movers", "/api/stocks-version", "/")) {
  $r = & curl.exe -s -o NUL -w "%{http_code} %{time_total}s" --max-time 15 "http://${Ip}:8000$u"
  Write-Host ("  {0,-24} {1}" -f $u, $r)
}
$bars = & curl.exe -s --max-time 25 "http://${Ip}:8000/api/stock-data/intraday/paginated?ticker=SBIN&interval=5m&limit=500"
try { Write-Host ("  SBIN 5m bars: " + (@($bars | ConvertFrom-Json).candles).Count) } catch { Write-Host "  SBIN check failed" -ForegroundColor Yellow }

foreach ($iv in @("5m", "1D")) {
  $c = & curl.exe -s --max-time 25 "http://${Ip}:8000/api/options/candles?symbol=NIFTY09NOV2624500CE&interval=$iv&days=365"
  try { Write-Host ("  contract $iv bars: " + (@($c | ConvertFrom-Json).candles).Count) } catch { Write-Host "  contract $iv failed" -ForegroundColor Yellow }
}

Write-Host "`nIf those look right, the backend is serving. Remember: if the public IP" -ForegroundColor Yellow
Write-Host "changed, the leveragx.tech A record must be updated too." -ForegroundColor Yellow
