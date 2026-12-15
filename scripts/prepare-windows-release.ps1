param([Parameter(Mandatory)][ValidatePattern('^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$')][string] $Version)

$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot '../build/tuta/artifacts/desktop'
$base = "BetterTuta-$Version-Windows-x64"
$installer = Get-Item -LiteralPath (Join-Path $directory "$base.exe")
if (!(Test-Path -LiteralPath (Join-Path $directory "$base.zip") -PathType Leaf)) { throw "Missing $base.zip" }
if ($installer.VersionInfo.ProductVersion -cne $Version) { throw 'Unexpected installer version' }
if (Test-Path -LiteralPath (Join-Path $directory 'win-unpacked/resources/app-update.yml')) { throw 'Unexpected update feed in manual build' }
