# fund-reco 갱신(이 PC에서): git pull --rebase → node update.js(OUT_DIR=docs) → 바뀐 파일 커밋 「data update (PC)」 → push
# 윈도우 작업 스케줄러 「fund-reco 갱신」이 매일 08:40·19:40에 돌린다(Claude를 쓰지 않음). 기록: logs\local_update.log
# 금융투자협회가 깃허브 서버 접속을 끊어서(2026-11-27~) 이 PC에서 받는다. 깃허브 update.yml은 10시간 안에 이 커밋이 있으면 건너뛴다.
# 법제처 키(LAW_OC)는 깃허브 비밀값에만 있어 여기서는 넣지 않는다(lawwatch.js가 지난번 결과를 씀).
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
Set-Location $root
New-Item -ItemType Directory -Force (Join-Path $root 'logs') | Out-Null
$log = Join-Path $root 'logs\local_update.log'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
function Write-Log($m) { Add-Content -Path $log -Encoding UTF8 -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) }
function Invoke-Logged($exe, [string[]]$a) {
  $out = & $exe @a 2>&1 | ForEach-Object { "$_" }
  if ($out) { Add-Content -Path $log -Encoding UTF8 -Value $out }
  return $LASTEXITCODE
}
$git = 'git'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Users\rkrjr\AppData\Local\Microsoft\WinGet\Packages\OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe\node-v24.20.0-win-x64\node.exe' }

Write-Log '시작'
if ((Invoke-Logged $git @('pull', '--rebase', '--autostash', '-q')) -ne 0) {
  Invoke-Logged $git @('rebase', '--abort') | Out-Null
  Write-Log 'pull 실패, 끝냄'; exit 1
}
$env:OUT_DIR = 'docs'; $env:OUT_NAME = 'index.html'
Remove-Item Env:LAW_OC -ErrorAction SilentlyContinue
if ((Invoke-Logged $node @('update.js')) -ne 0) { Write-Log 'update.js 실패(기존 페이지 그대로), 끝냄'; exit 1 }

$files = @('docs', 'holdings.json', 'history.json', 'funetf-nav.json', 'metlife-cache.json', 'tdfinfo.json', 'pension.json', 'lawwatch.json', 'navstore.json', 'kofia-map.json')
Invoke-Logged $git (@('add', '--') + $files) | Out-Null
& $git diff --cached --quiet
if ($LASTEXITCODE -eq 0) { Write-Log '바뀐 것 없음, 끝냄'; exit 0 }
Invoke-Logged $git @('commit', '-q', '-m', 'data update (PC)') | Out-Null
for ($i = 1; $i -le 4; $i++) {
  if ((Invoke-Logged $git @('push', '-q')) -eq 0) { Write-Log "올림($i 번째 시도)"; exit 0 }
  Start-Sleep -Seconds 20
  # 그 사이 깃허브 안전망 등이 올린 커밋이 있으면 우리 커밋을 위에 다시 얹는다(만든 자료는 이번 것이 최신이라 충돌 나면 우리 쪽을 씀)
  if ((Invoke-Logged $git @('pull', '--rebase', '-X', 'theirs', '-q')) -ne 0) {
    Invoke-Logged $git @('rebase', '--abort') | Out-Null
    Invoke-Logged $git @('fetch', '-q') | Out-Null
    # 원격을 기준으로 두고 만든 자료 파일만 다시 커밋한다(다른 파일은 원격 것으로 되돌림)
    $other = @(& $git diff --name-only HEAD origin/main -- . ($files | ForEach-Object { ":(exclude)$_" }))
    Invoke-Logged $git @('reset', '-q', '--mixed', 'origin/main') | Out-Null
    Invoke-Logged $git (@('add', '--') + $files) | Out-Null
    Invoke-Logged $git @('commit', '-q', '-m', 'data update (PC)') | Out-Null
    if ($other.Count) { Invoke-Logged $git (@('checkout', 'origin/main', '--') + $other) | Out-Null }
  }
}
Write-Log 'push 실패, 끝냄'; exit 1
