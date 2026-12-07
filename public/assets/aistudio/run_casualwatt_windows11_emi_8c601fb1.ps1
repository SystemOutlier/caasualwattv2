# ============================================================================
# CasualWatt — Launcher Headless Quiet-Lab per Windows 11 (CPU Windows EMI)
# Esegui in PowerShell come Amministratore con browser e app chiuse
# ============================================================================
$ErrorActionPreference = "Stop"
$env:PYTHONPATH = "casualwatt_core/src"
$env:OLLAMA_HOST = "http://localhost:11434"

Write-Host "=== 1. Verifica Sensori Windows EMI e Quiescenza OS ===" -ForegroundColor Cyan
python -m casualwatt.cli probe
python -m casualwatt.cli baseline-check --mode quiet_lab

Write-Host "=== 2. Avvio Campagna Sperimentale MAEF + Scomposizione 5-Fasi ===" -ForegroundColor Green
python casualwatt_core/scripts/run_thesis_benchmark.py `
  --environment-profile windows_cpu_emi `
  --only-local `
  --suite thesis `
  --local-models "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest,llama3.2:3b,functiongemma:270m-it-fp16,llama3.1:8b" `
  --runs 3 `
  --warmup 1 `
  --baseline-mode both `
  --baseline-min-duration 3 `
  --baseline-post-cooldown 3 `
  --cooldown 4 `
  --phase-cooldown 8 `
  --enable-phases --teardown-tail 1.5 --no-think `
  --output-dir "thesis_results/windows11_emi"

Write-Host "=== Campagna completata! Carica il JSON in 'thesis_results/windows11_emi' nello Studio Report Tesi ===" -ForegroundColor Green