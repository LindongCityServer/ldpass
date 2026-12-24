$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$scriptPath = Join-Path $PSScriptRoot 'ensure-nginx-private-routes.ps1'
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ldpass-nginx-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
try {
  $existing = Join-Path $tempRoot 'site.conf'
  $output = Join-Path $tempRoot 'generated.conf'
  Set-Content -LiteralPath $existing -Value "server {`n    location = /health { proxy_pass http://127.0.0.1:3200; }`n}" -Encoding UTF8

  $preview = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath `
    -ExistingConfigPath $existing -OutputPath $output -Preview
  $previewText = $preview -join "`n"
  if (-not $previewText.Contains("proxy_set_header Host `$host")) { throw 'missing Host header' }
  if (-not $previewText.Contains("proxy_set_header X-Real-IP `$remote_addr")) { throw 'missing X-Real-IP header' }
  if (-not $previewText.Contains("proxy_set_header X-Forwarded-For `$proxy_add_x_forwarded_for")) { throw 'missing X-Forwarded-For header' }
  if (-not $previewText.Contains("proxy_set_header X-Forwarded-Proto `$scheme")) { throw 'missing X-Forwarded-Proto header' }
  if (-not $previewText.Contains('proxy_http_version 1.1')) { throw 'missing HTTP version' }
  if (-not $previewText.Contains('location = /api {')) { throw 'missing /api exact location' }

  $duplicateConfig = Join-Path $tempRoot 'duplicate.conf'
  Set-Content -LiteralPath $duplicateConfig -Value "location ^~ /admin/ { proxy_pass http://127.0.0.1:3200; }" -Encoding UTF8
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath `
    -ExistingConfigPath $duplicateConfig -OutputPath (Join-Path $tempRoot 'duplicate-out.conf') -Preview 2>$null
  $duplicateExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousPreference
  if ($duplicateExitCode -eq 0) { throw '已有 /admin/ location 时应失败避免重复' }

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath `
    -ExistingConfigPath $existing -OutputPath $output
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $output)) { throw '首次生成失败' }
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath `
    -ExistingConfigPath $existing -OutputPath $output 2>$null
  $rerunExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousPreference
  if ($rerunExitCode -eq 0) { throw '重复运行未拒绝覆盖已有输出' }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath `
    -ExistingConfigPath $existing -OutputPath $output -Force
  if ($LASTEXITCODE -ne 0) { throw 'Force 重生成失败' }

  Write-Output 'ensure-nginx-private-routes tests passed'
}
finally {
  Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
