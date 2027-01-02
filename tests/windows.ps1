param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) "Plastic Tree $([guid]::NewGuid())"
$python = (Get-Command python.exe).Source
$oldPath = $env:PATH
$oldPlugins = $env:QT_PLUGIN_PATH
try {
    Expand-Archive -LiteralPath $Archive -DestinationPath $root
    foreach ($name in @('plastictreed.exe', 'ffmpeg.exe', 'ffprobe.exe', 'startup.ps1',
            'msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll',
            'tag.dll', 'Qt6Multimedia.dll', 'multimedia/ffmpegmediaplugin.dll', 'client/sw.js')) {
        if (!(Test-Path -LiteralPath (Join-Path $root $name) -PathType Leaf)) {
            throw "Missing Windows release file: $name"
        }
    }
    $env:QT_PLUGIN_PATH = $null
    $env:PATH = "$root;$env:SystemRoot\System32"
    $exe = Join-Path $root 'plastictreed.exe'
    & $exe --help
    if ($LASTEXITCODE) { throw "Server startup failed: $LASTEXITCODE" }
    & $python "$PSScriptRoot/smoke.py" $exe
    if ($LASTEXITCODE) { throw 'Windows playback smoke test failed' }
} finally {
    $env:PATH = $oldPath
    $env:QT_PLUGIN_PATH = $oldPlugins
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
