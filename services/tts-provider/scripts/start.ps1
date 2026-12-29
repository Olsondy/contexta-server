param(
    [ValidateSet('voxcpm2', 'qwen3', 'kokoro')][string]$Engine,
    [string]$EnvironmentName
)
$ErrorActionPreference = 'Stop'
$servicePath = Split-Path -Parent $PSScriptRoot
# Without -Engine, resolve it as the service does: process environment, then .env, then qwen3.
if ($Engine) {
    $env:TTS_ENGINE = $Engine
} elseif ($env:TTS_ENGINE) {
    $Engine = $env:TTS_ENGINE
} else {
    $envFile = Join-Path $servicePath '.env'
    $setting = if (Test-Path -LiteralPath $envFile) {
        Select-String -LiteralPath $envFile -Pattern '^\s*TTS_ENGINE\s*=\s*(\S+)' | Select-Object -Last 1
    }
    $Engine = if ($setting) { $setting.Matches[0].Groups[1].Value.Trim([char[]]"'`"") } else { 'qwen3' }
}
if (-not $EnvironmentName) {
    $EnvironmentName = switch ($Engine) {
        'voxcpm2' { 'contexta-tts' }
        'kokoro' { 'contexta-tts-kokoro' }
        default { 'contexta-tts-qwen' }
    }
}
Push-Location -LiteralPath $servicePath
try {
    # Prefer the executable on Windows instead of a PATH batch-file shim.
    $condaExecutable = Get-Command conda.exe -ErrorAction SilentlyContinue
    $condaRunner = if ($condaExecutable) { $condaExecutable.Source } else { 'conda' }
    Write-Host "Starting Contexta TTS: environment=$EnvironmentName engine=$Engine"
    & $condaRunner run --no-capture-output -n $EnvironmentName python -u -m tts_provider.cli
    if ($LASTEXITCODE -ne 0) { throw 'TTS service exited unsuccessfully.' }
} finally {
    Pop-Location
}
