# Cuts a new release: bumps package.json version, builds server.exe, tags,
# pushes, and publishes a GitHub release with server.exe attached (via gh CLI
# if installed, otherwise prints the manual upload steps).
# Usage: ./release.ps1 0.2.0

param(
    [Parameter(Mandatory = $true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"

$pkgPath = Join-Path $PSScriptRoot "package.json"
$pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
$pkg.version = $Version
($pkg | ConvertTo-Json -Depth 10) | Set-Content $pkgPath

npm run build:server-exe
if ($LASTEXITCODE -ne 0) { throw "build:server-exe failed" }

git add package.json
git commit -m "Release v$Version"
git tag "v$Version"
git push
git push origin "v$Version"

$exePath = Join-Path $PSScriptRoot "installer\dist\server.exe"

if (Get-Command gh -ErrorAction SilentlyContinue) {
    gh release create "v$Version" $exePath --title "v$Version" --notes "Release v$Version"
} else {
    Write-Host ""
    Write-Host "gh CLI not found. Publish manually:"
    Write-Host "  1. Go to https://github.com/cannonball361/video-clipper/releases/new"
    Write-Host "  2. Tag: v$Version (already pushed)"
    Write-Host "  3. Attach file: $exePath"
    Write-Host "  4. Publish release"
}
