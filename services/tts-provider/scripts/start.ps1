param(
    [ValidateSet('voxcpm2', 'qwen3')][string]$Engine,
    [string]$EnvironmentName
)
$ErrorActionPreference = 'Stop'
# Without -Engine the service uses TTS_ENGINE from .env.
if ($Engine) { $env:TTS_ENGINE = $Engine }
if (-not $EnvironmentName) {
    $EnvironmentName = if ($Engine -eq 'qwen3') { 'contexta-tts-qwen' } else { 'contexta-tts' }
}
$servicePath = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $servicePath
try {
    # Prefer the executable on Windows instead of a PATH batch-file shim.
    $condaExecutable = Get-Command conda.exe -ErrorAction SilentlyContinue
    $condaRunner = if ($condaExecutable) { $condaExecutable.Source } else { 'conda' }
    $engineLabel = if ($Engine) { $Engine } else { 'from .env' }
    Write-Host "Starting Contexta TTS: environment=$EnvironmentName engine=$engineLabel"
    & $condaRunner run --no-capture-output -n $EnvironmentName python -u -m tts_provider.cli
    if ($LASTEXITCODE -ne 0) { throw 'TTS service exited unsuccessfully.' }
} finally {
    Pop-Location
}
