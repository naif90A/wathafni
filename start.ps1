$portable = Join-Path $env:LOCALAPPDATA "node-v26.15.0-win-x64\node.exe"
$node = if (Test-Path $portable) { $portable } else { "node" }
Set-Location $PSScriptRoot
& $node server.js
