#Requires -RunAsAdministrator
[CmdletBinding(DefaultParameterSetName = 'Install')]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^ContextaBridge-[a-zA-Z0-9][a-zA-Z0-9-]*$')]
    [string]$Name,

    [Parameter(Mandatory, ParameterSetName = 'Install')]
    [switch]$Install,

    [Parameter(Mandatory, ParameterSetName = 'Uninstall')]
    [switch]$Uninstall,

    [Parameter(Mandatory, ParameterSetName = 'Install')]
    [string]$Binary,

    [Parameter(Mandatory, ParameterSetName = 'Install')]
    [string]$Config,

    [Parameter(Mandatory, ParameterSetName = 'Install')]
    [string]$LogFile,

    [Parameter(Mandatory, ParameterSetName = 'Install')]
    [PSCredential]$Credential
)

$ErrorActionPreference = 'Stop'

if ($Uninstall) {
    $registered = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if ($registered) {
        Stop-Service -InputObject $registered
        & "$env:SystemRoot\System32\sc.exe" delete $Name
        if ($LASTEXITCODE -ne 0) { throw "Could not delete service $Name." }
    }
    return
}

if (Get-Service -Name $Name -ErrorAction SilentlyContinue) {
    throw "Service $Name already exists."
}
if ($Credential.UserName -match '(?i)(?:^|\\)(LocalSystem|System|LocalService|Local Service|NetworkService|Network Service|Administrator)$') {
    throw 'Use the dedicated low-privilege Windows account.'
}
foreach ($filePath in @($Binary, $Config, $LogFile)) {
    if ($filePath -notmatch '^(?:[A-Za-z]:\\|\\\\)' -or $filePath -match '["\r\n]') {
        throw 'Use absolute paths for the executable, configuration and log.'
    }
}
foreach ($filePath in @($Binary, $Config)) {
    if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
        throw "File does not exist: $filePath"
    }
}
if (-not (Test-Path -LiteralPath (Split-Path -Parent $LogFile) -PathType Container)) {
    throw 'Create the private service log directory first.'
}

$command = '"{0}" -windows-service "{1}" -env-file "{2}" -log-file "{3}"' -f $Binary, $Name, $Config, $LogFile
New-Service -Name $Name -DisplayName "Contexta CLI Bridge ($Name)" -BinaryPathName $command `
    -Credential $Credential -StartupType Automatic | Out-Null
Start-Service -Name $Name
Get-Service -Name $Name
