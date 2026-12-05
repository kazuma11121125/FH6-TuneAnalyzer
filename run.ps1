param(
    [string]$Config = "config.json",
    [string]$VcpkgRoot = $env:VCPKG_ROOT
)

$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    if (-not $VcpkgRoot) {
        throw "Set VCPKG_ROOT to the vcpkg directory before running this script."
    }
    $Toolchain = Join-Path $VcpkgRoot "scripts/buildsystems/vcpkg.cmake"
    cmake -S . -B build "-DCMAKE_TOOLCHAIN_FILE=$Toolchain" -DVCPKG_TARGET_TRIPLET=x64-windows -A x64
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    cmake --build build --config Release --parallel
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm.cmd --prefix frontend ci
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm.cmd --prefix frontend run build
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    & (Join-Path $PSScriptRoot "build/Release/fh6.exe") $Config
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
