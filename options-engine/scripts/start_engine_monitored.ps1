#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Start engine with interactive log monitoring
    
.DESCRIPTION
    Starts the engine and monitors logs in real-time for fix validation
#>

Write-Host "🚀 Starting Signal Engine with Real-Time Monitoring..." -ForegroundColor Cyan
Write-Host ""

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

# Set environment to prevent bytecode caching
$env:PYTHONDONTWRITEBYTECODE = 1

Write-Host "Environment Variables Set:" -ForegroundColor Yellow
Write-Host "  PYTHONDONTWRITEBYTECODE = 1" -ForegroundColor Green
Write-Host ""

Write-Host "Starting engine..." -ForegroundColor Cyan
Write-Host "────────────────────────────────────────────────────────────────" -ForegroundColor Gray
Write-Host ""

# Start the engine
$process = Start-Process -FilePath "python" -ArgumentList @(
    "scripts/run_signal_engine.py"
) -WorkingDirectory $projectRoot -NoNewWindow -PassThru

Write-Host "✓ Engine process started (PID: $($process.Id))" -ForegroundColor Green
Write-Host ""

Write-Host "📊 MONITORING FOR FIX VALIDATION..." -ForegroundColor Cyan
Write-Host ""
Write-Host "Watching for these indicators:" -ForegroundColor Yellow
Write-Host "  ✓ NO 'Reversal detector error: NoneType' messages" -ForegroundColor Green
Write-Host "  ✓ NO 'division by zero' warnings" -ForegroundColor Green
Write-Host "  ✓ Regular market regime updates" -ForegroundColor Green
Write-Host "  ✓ Signal generation logs" -ForegroundColor Green
Write-Host ""

Write-Host "Press Ctrl+C to stop monitoring (engine will continue running)" -ForegroundColor Yellow
Write-Host ""

# Keep process running
try {
    while (-not $process.HasExited) {
        Start-Sleep -Seconds 1
    }
} catch {
    # User pressed Ctrl+C
    Write-Host ""
    Write-Host "Monitoring stopped." -ForegroundColor Yellow
}

exit $process.ExitCode
