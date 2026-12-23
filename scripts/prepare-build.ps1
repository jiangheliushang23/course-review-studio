$ErrorActionPreference = 'Stop'
$toolsDir = Join-Path $PSScriptRoot '..\.tools'
New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
$tools = @{
  'nsis-3.0.4.1'='9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa'
  'nsis-resources-3.4.1'='593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103'
}
foreach ($tool in $tools.Keys) {
  $archive = Join-Path $toolsDir "$tool.7z"
  $target = Join-Path $toolsDir $tool
  curl.exe -fLsS --max-time 45 --retry 2 "https://npmmirror.com/mirrors/electron-builder-binaries/$tool/$tool.7z" -o $archive
  if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $archive).Hash -ne $tools[$tool]) { throw "Unable to verify $tool" }
  & "$PSScriptRoot\..\node_modules\7zip-bin\win\x64\7za.exe" x $archive "-o$target" -y
  if ($LASTEXITCODE) { throw "Unable to extract $tool" }
}
