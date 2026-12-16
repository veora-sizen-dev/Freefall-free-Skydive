<#
Checks a built Tiller on real Windows: checksums, signature, silent install,
first start, what it needs, crash clean-up, upgrade, uninstall. Used by the
Desktop workflow, and by hand on a TEST computer or virtual machine:

    powershell -ExecutionPolicy Bypass -File verify-windows.ps1 -Release C:\path\to\release

It installs and removes Tiller for this account. It refuses to run where Tiller
or its settings already exist. Each line says PASS, FAIL, BLOCKED or UNVERIFIED.
Exit code 1 if anything failed. Works in Windows PowerShell 5.1 and later.
#>
param(
  [string]$Release = "$PSScriptRoot\..\release",
  [string]$Report = "$PSScriptRoot\..\release\windows-check.json"
)
$ErrorActionPreference = "Stop"
$rows = New-Object System.Collections.ArrayList
function Row($name, $status, $note) {
  [void]$rows.Add([pscustomobject]@{ check = $name; status = $status; note = "$note" })
  Write-Host ("{0,-11}{1,-46}{2}" -f $status, $name, $note)
}
function Check($name, [scriptblock]$run) {
  try { $note = & $run | Select-Object -Last 1; Row $name "PASS" $note; return $true | Out-Null }
  catch { Row $name "FAIL" $_.Exception.Message }
}
function WaitFor($what, $seconds, [scriptblock]$ok) {
  $until = (Get-Date).AddSeconds($seconds)
  while (-not (& $ok)) {
    if ((Get-Date) -gt $until) { throw "$what did not happen within $seconds s" }
    Start-Sleep -Milliseconds 300
  }
}
$data = "$env:APPDATA\Tiller"
# Not $run: inside a check that is the check itself.
$autostart = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
function Entry { Get-ItemProperty $uninstallKey -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "Tiller*" } }
# Only processes started from the folder under test.
function Ours { Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$dir\", "OrdinalIgnoreCase") } }
# The portable version unpacks itself into a new folder under Temp.
function Unpacked($names) { Get-CimInstance Win32_Process | Where-Object { $_.Name -in $names -and $_.ExecutablePath -match '\\AppData\\Local\\Temp\\' } }
function Run($file, $arguments) {
  $p = Start-Process $file -ArgumentList $arguments -PassThru
  $null = $p.Handle # or the exit code is lost in PowerShell 5.1
  if (-not $p.WaitForExit(300000)) { $p.Kill(); throw "$file did not end within 5 minutes" }
  if ($p.ExitCode) { throw "$file ended with code $($p.ExitCode)" }
}

# Whatever stops this script also ends up in the report.
trap {
  Row "The check itself" "FAIL" "$($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
  $rows | ConvertTo-Json | Set-Content $Report -Encoding UTF8
  exit 1
}

if ((Test-Path $data) -or (Entry)) { throw "Tiller or its settings are already here ($data). Use a clean test computer." }
$Release = (Resolve-Path $Release).Path
$setup = Get-ChildItem "$Release\Tiller-Setup-*.exe" | Select-Object -First 1
$portable = Get-ChildItem "$Release\Tiller-Portable-*.exe" | Select-Object -First 1
if (-not $setup -or -not $portable) { throw "the installer or the portable version is missing in $Release" }
$dir = "$env:LOCALAPPDATA\TillerTest"
if (Test-Path $dir) { throw "$dir is already here. Remove it first." }

$os = Get-CimInstance Win32_OperatingSystem
$client = $os.ProductType -eq 1
Row "Windows version" $(if ($client) { "PASS" } else { "UNVERIFIED" }) "$($os.Caption) $($os.Version)$(if (-not $client) { '; a server system, not Windows 10 or 11' })"

Check "Checksums match" {
  $lines = Get-Content "$Release\SHA256SUMS.txt" | Where-Object { $_ }
  if ($lines.Count -ne 2) { throw "expected 2 checksums, found $($lines.Count)" }
  foreach ($l in $lines) {
    $sum, $name = $l -split "\s+", 2
    if ((Get-FileHash "$Release\$name" -Algorithm SHA256).Hash -ne $sum) { throw "$name does not match" }
  }
}
foreach ($f in $setup, $portable) {
  $s = Get-AuthenticodeSignature $f.FullName
  # Reported as it is. "NotSigned" is the truth for now, and no pass.
  Row "Signature of $($f.Name)" $(if ($s.Status -eq "Valid") { "PASS" } else { "UNVERIFIED" }) "$($s.Status)"
}

Check "Installs silently, without administrator rights asked" { Run $setup.FullName @("/S", "/D=$dir") }
Check "Every needed file is there" {
  foreach ($f in "Tiller.exe", "resources\python\python.exe", "resources\bin\freefall-windows.exe", "resources\licenses\Freefall-LICENSE.txt") {
    if (-not (Test-Path "$dir\$f")) { throw "$f is missing" }
  }
}
Check "Listed in Windows Settings > Apps" { if (-not (Entry)) { throw "no entry" } }

# From here on only Windows' own folders are on PATH: no Python, Node or Rust.
$oldPath = $env:PATH
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
Remove-Item "Env:PYTHONHOME", "Env:PYTHONPATH" -ErrorAction SilentlyContinue
try {
  Check "The bundled engine runs without developer tools" {
    $out = & "$dir\resources\python\python.exe" -P -m freefall.cli ping --provider fake:demo
    if ($LASTEXITCODE) { throw "exit code $LASTEXITCODE : $out" }
  }
  Check "The native part starts and ends" {
    $out = '{"op":"quit"}' | & "$dir\resources\bin\freefall-windows.exe" --host
    if ($LASTEXITCODE) { throw "exit code $LASTEXITCODE : $out" }
  }
  function StartApp {
    Start-Process "$dir\Tiller.exe" | Out-Null
    WaitFor "the engine and the native part" 90 {
      $names = @(Ours | ForEach-Object Name)
      ($names -contains "python.exe") -and ($names -contains "freefall-windows.exe")
    }
  }
  Check "The app starts its engine and native part" { StartApp }
  Check "The engine listens on this computer only" {
    WaitFor "listening" 60 { Get-NetTCPConnection -State Listen -OwningProcess (@(Ours | Where-Object Name -eq "python.exe").ProcessId) -ErrorAction SilentlyContinue }
    $open = Get-NetTCPConnection -State Listen -OwningProcess (@(Ours).ProcessId) -ErrorAction SilentlyContinue
    $bad = $open | Where-Object { $_.LocalAddress -notin "127.0.0.1", "::1" }
    if ($bad) { throw "also on $($bad.LocalAddress -join ', ')" }
  }
  Check "It stays up, and its log has no problem" {
    Start-Sleep 8
    $names = @(Ours | ForEach-Object Name)
    foreach ($n in "Tiller.exe", "python.exe", "freefall-windows.exe") { if ($names -notcontains $n) { throw "$n is gone" } }
    $log = "$data\logs\tiller.log"
    if (Test-Path $log) {
      $bad = Select-String -Path $log -Pattern '"event":"(problem|window crashed|brain exited|host exited|host did not start)"'
      if ($bad) { throw $bad[0].Line }
    }
  }
  Check "If the app crashes, nothing is left running" {
    Get-Process Tiller -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dir) } | Stop-Process -Force
    WaitFor "the end of the engine and native part" 20 { -not (Ours) }
  }
  Check "An installer over the old one keeps the settings" {
    Set-Content "$data\keep-me.txt" "mine"
    Run $setup.FullName @("/S", "/D=$dir")
    if (-not (Test-Path "$dir\Tiller.exe")) { throw "the program is gone" }
    if (-not (Test-Path "$data\keep-me.txt")) { throw "the settings are gone" }
  }
  Check "It starts after the upgrade" {
    StartApp
    Get-Process Tiller | Where-Object { $_.Path -and $_.Path.StartsWith($dir) } | Stop-Process -Force
    WaitFor "its end" 20 { -not (Ours) }
  }
  Check "The uninstaller removes the program, and only that" {
    $beside = Join-Path (Split-Path $dir) "tiller-neighbour.txt"
    Set-Content $beside "not yours"
    Set-ItemProperty $autostart -Name "app.tiller.desktop" -Value "test"
    # _?= makes it run in place, so that this script can wait for it.
    Run "$dir\Uninstall Tiller.exe" @("/S", "_?=$dir")
    $left = @(Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue | Where-Object Name -ne "Uninstall Tiller.exe")
    if ($left) { throw "left behind: $($left[0].FullName) and $($left.Count - 1) more" }
    if (Entry) { throw "still listed in Settings > Apps" }
    if ((Get-ItemProperty $autostart).PSObject.Properties.Name -contains "app.tiller.desktop") { throw "still starts with Windows" }
    if (-not (Test-Path $beside)) { throw "a file outside its folder was removed" }
    Remove-Item $beside
  }
  Check "The uninstaller keeps the user's settings" { if (-not (Test-Path "$data\keep-me.txt")) { throw "the settings are gone" } }
  Check "The portable version starts" {
    Start-Process $portable.FullName | Out-Null
    WaitFor "its engine and native part" 180 {
      (Unpacked "python.exe") -and (Unpacked "freefall-windows.exe")
    }
    Unpacked "Tiller.exe" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    WaitFor "its end" 30 { -not (Unpacked "python.exe", "freefall-windows.exe") }
  }
}
finally {
  $env:PATH = $oldPath
  Remove-ItemProperty $autostart -Name "app.tiller.desktop" -ErrorAction SilentlyContinue
  $rows | ConvertTo-Json | Set-Content $Report -Encoding UTF8
}
# The settings folder was made by this test; it stays for you to look at.
if ($rows | Where-Object status -eq "FAIL") { exit 1 }
