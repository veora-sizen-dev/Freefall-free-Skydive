<#
Runs the Tiller test cases (cases.json) on real Windows and keeps the evidence.

    powershell -ExecutionPolicy Bypass -File validate.ps1 -Release C:\path\to\release

1. Automated: installers (verify-windows.ps1), real capture / UI Automation /
   mouse / keys (needs Rust and this repository), start time and idle load.
2. By hand, unless -Auto: shows each case, asks what happened, and accepts PASS
   only with the evidence the case asks for. Stop at any time with Q; the next
   run goes on where you stopped. -Redo WIN-VOICE-003 repeats one case.

Use a TEST computer and a test account. Screenshots show the whole desktop.
Tiller hides its own windows from screen recorders (on purpose), so film those
with a phone or an HDMI recorder and give the file name when asked.
With ffmpeg on PATH, -Record films the desktop, and -Microphone "name" records
that microphone, only between the two Enter presses of one case.

Works in Windows PowerShell 5.1 and later. Exit code 1 if an automated case is
not passed or blocked, or if a file in the evidence looks like it holds a key.
#>
param(
  [string]$Release = "$PSScriptRoot\..\release",
  [string]$App = "",
  [string]$Out = "$PSScriptRoot\..\..\artifacts\windows-validation",
  [int]$IdleMinutes = 5,
  [string[]]$Redo = @(),
  [string]$Microphone = "",
  [switch]$Auto,
  [switch]$Record
)
$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") { throw "BLOCKED: this needs real Windows. Nothing was run and nothing was written." }
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
foreach ($d in "screenshots", "screen-recordings", "audio", "logs", "test-results", "performance", "reports", "metadata") {
  New-Item -ItemType Directory -Force "$Out\$d" | Out-Null
}
$Out = (Resolve-Path $Out).Path
$resultsFile = "$Out\test-results\results.json"
$cases = (Get-Content "$PSScriptRoot\cases.json" -Raw -Encoding UTF8 | ConvertFrom-Json).cases

Add-Type -AssemblyName "System.Windows.Forms", "System.Drawing"
Add-Type -Namespace Tiller -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][Tiller.Dpi]::SetProcessDPIAware()

function Stamp { Get-Date -Format "yyyy-MM-dd_HH-mm-ss" }
function Relative($path) { $path.Substring($Out.Length + 1).Replace("\", "/") }
function Screenshot($id) {
  $s = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object System.Drawing.Bitmap $s.Width, $s.Height
  $g = [System.Drawing.Graphics]::FromImage($picture)
  $g.CopyFromScreen($s.Location, [System.Drawing.Point]::Empty, $s.Size)
  $file = "$Out\screenshots\${id}_$(Stamp).png"
  $picture.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $picture.Dispose()
  Relative $file
}

# ---- the computer ----
$os = Get-CimInstance Win32_OperatingSystem
$version = Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion"
function Tool($name, $arguments) {
  if (Get-Command $name -ErrorAction SilentlyContinue) { "$(cmd /c "$name $arguments 2>&1")" } else { "not installed" }
}
$setup = Get-ChildItem "$Release\Tiller-Setup-*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
$appVersion = "unknown"
if ($setup) { $appVersion = $setup.VersionInfo.ProductVersion }
$osName = "$($os.Caption) $($version.DisplayVersion) (build $($os.BuildNumber).$($version.UBR))"
$metadata = [ordered]@{
  time = (Get-Date).ToString("o")
  windows = $osName
  client = ($os.ProductType -eq 1) # false: a server edition, not Windows 10 or 11
  cpu = "$((Get-CimInstance Win32_Processor | Select-Object -First 1).Name)".Trim()
  cores = [Environment]::ProcessorCount
  ramGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
  gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object Name)
  displays = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { "$($_.Bounds.Width)x$($_.Bounds.Height) at $($_.Bounds.X),$($_.Bounds.Y)" })
  scalingPercent = [math]::Round([System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero).DpiX / 96 * 100)
  sound = @(Get-CimInstance Win32_SoundDevice | ForEach-Object Name)
  diskFreeGB = [math]::Round((Get-PSDrive ($env:SystemDrive.Substring(0, 1))).Free / 1GB, 1)
  python = Tool "python" "--version"
  rust = Tool "rustc" "--version"
  appVersion = $appVersion
  gitCommit = Tool "git" "-C `"$repo`" rev-parse HEAD"
}
$metadata | ConvertTo-Json | Set-Content "$Out\metadata\system_$(Stamp).json" -Encoding UTF8

# ---- results ----
$results = [ordered]@{}
if (Test-Path $resultsFile) {
  $old = Get-Content $resultsFile -Raw -Encoding UTF8 | ConvertFrom-Json
  # One folder holds one build on one Windows, or a PASS would count for another.
  foreach ($k in "windows", "appVersion", "gitCommit") {
    if ($old.metadata.$k -ne $metadata[$k]) { throw "$Out holds results for another $k ($($old.metadata.$k)). Give a new folder with -Out." }
  }
  foreach ($r in $old.results) { $results[$r.id] = $r }
}
function Save {
  [ordered]@{ metadata = $metadata; results = @($results.Values) } | ConvertTo-Json -Depth 6 | Set-Content $resultsFile -Encoding UTF8
}
function Result($case, $status, $actual, $more = @{}) {
  $row = [ordered]@{
    id = $case.id; name = $case.name; area = $case.area; status = $status; time = (Get-Date).ToString("o")
    windows = $osName; appVersion = $appVersion; steps = @($case.steps); expected = $case.expect; actual = "$actual"
    screenshot = @(); video = @(); audio = @(); log = @(); errors = ""; notes = ""
  }
  foreach ($k in $more.Keys) { $row[$k] = $more[$k] }
  $results[$case.id] = [pscustomobject]$row
  Save
  if ($Auto -and -not $case.auto) { return } # only noise in a run without a tester
  Write-Host ("{0,-11}{1,-18}{2}  {3}" -f $status, $case.id, $case.name, $actual)
}
function Todo($kind) {
  $cases | Where-Object { $_.auto -and $_.auto.StartsWith("${kind}:") -and (-not $results.Contains($_.id) -or $results[$_.id].status -eq "NOT TESTED" -or $Redo -contains $_.id) }
}

# ---- 1. installers ----
$todo = @(Todo "install")
if ($todo) {
  $check = "$Out\test-results\windows-check.json"
  $log = "$Out\logs\installers_$(Stamp).log"
  Remove-Item $check -ErrorAction SilentlyContinue
  $script = "$PSScriptRoot\..\scripts\verify-windows.ps1"
  # Started from PowerShell 7, Windows PowerShell would look for its own modules
  # in the folders of 7 and fail. Without the variable it uses its own.
  $modules = $env:PSModulePath
  $env:PSModulePath = $null
  cmd /c "powershell -NoProfile -ExecutionPolicy Bypass -File `"$script`" -Release `"$Release`" -Report `"$check`" > `"$log`" 2>&1"
  $env:PSModulePath = $modules
  if ($Auto) { Get-Content $log | Where-Object { $_ -notmatch "^PASS" } | Select-Object -Last 40 | ForEach-Object { Write-Host "  installers | $_" } }
  $rows = @()
  if (Test-Path $check) { $rows = @(Get-Content $check -Raw -Encoding UTF8 | ConvertFrom-Json | ForEach-Object { $_ }) }
  foreach ($c in $todo) {
    $mine = @($rows | Where-Object { $_.check -like $c.auto.Substring(8) })
    $note = ($mine | ForEach-Object note | Where-Object { $_ }) -join "; "
    if (-not $mine) { $status = "NOT TESTED"; $note = "the installer check did not get this far; see the log" }
    elseif ($mine.status -contains "FAIL") { $status = "FAIL" }
    elseif (@($mine | Where-Object status -ne "PASS")) { $status = "BLOCKED" }
    else { $status = "PASS" }
    $more = @{ log = @(Relative $log) }
    if ($status -eq "FAIL") { $more.errors = $note; $more.screenshot = @(Screenshot $c.id) }
    Result $c $status $note $more
  }
}

# ---- 2. capture, UI Automation, mouse, keys ----
$todo = @(Todo "e2e")
if ($todo -and -not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  foreach ($c in $todo) { Result $c "NOT TESTED" "needs Rust on this computer (see docs/BUILD.md)" }
}
elseif ($todo) {
  $env:FREEFALL_WINDOWS_E2E = "1"
  $ran = @{}
  foreach ($c in $todo) {
    $test = $c.auto.Substring(4)
    if (-not $ran.ContainsKey($test)) {
      $log = "$Out\logs\${test}_$(Stamp).log"
      cmd /c "cargo test --locked --manifest-path `"$repo\clients\Cargo.toml`" -p freefall-windows --test e2e_windows -- --exact $test --test-threads=1 --nocapture > `"$log`" 2>&1"
      # A name that matches no test also ends with 0.
      $ok = ($LASTEXITCODE -eq 0) -and (Select-String -Path $log -Pattern "test result: ok\. 1 passed" -Quiet)
      $why = ""
      if (-not $ok) { $why = (@(Select-String -Path $log -Pattern "panicked at|error: |exit code: 0x|^CHECKED" -Context 0, 3 | Select-Object -First 3 | ForEach-Object { $_.Line; $_.Context.PostContext }) -join " / ") }
      $ran[$test] = @{ ok = $ok; why = $why; log = (Relative $log); said = (@(Select-String -Path $log -Pattern "(DISPLAYS|CONSOLE) .*" | ForEach-Object { $_.Matches[0].Value }) -join "; ") }
    }
    $r = $ran[$test]
    if ($r.ok) { Result $c "PASS" "test $test passed. $($r.said)" @{ log = @($r.log) } }
    else { Result $c "FAIL" "test $test did not pass: $($r.why)" @{ log = @($r.log); errors = $r.why; screenshot = @(Screenshot $c.id) } }
  }
}

# ---- 3. speed ----
if (-not $App) {
  foreach ($p in "$Release\win-unpacked\Tiller.exe", "$env:LOCALAPPDATA\Programs\Tiller\Tiller.exe") { if (-not $App -and (Test-Path $p)) { $App = (Resolve-Path $p).Path } }
}
# Prints time, number of processes, CPU % of the whole computer and memory.
$sampler = {
  param($folder, $seconds, $until)
  $cores = [Environment]::ProcessorCount
  $last = $null; $at = $null
  while ((Get-Date) -lt $until) {
    $p = @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$folder\", "OrdinalIgnoreCase") })
    $cpu = 0.0; $memory = 0.0
    foreach ($x in $p) { $cpu += $x.TotalProcessorTime.TotalSeconds; $memory += $x.WorkingSet64 / 1MB }
    $now = Get-Date
    if ($null -ne $last) {
      [pscustomobject]@{ time = $now.ToString("o"); processes = $p.Count; cpuPercent = [math]::Round([math]::Max(0.0, [double]($cpu - $last)) / ($now - $at).TotalSeconds / $cores * 100, 2); memoryMB = [math]::Round($memory) }
    }
    $last = $cpu; $at = $now
    Start-Sleep $seconds
  }
}
function Ours { Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$(Split-Path $App)\", "OrdinalIgnoreCase") } }
function StartApp {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  Start-Process $App | Out-Null
  while ($true) {
    $names = @(Ours | ForEach-Object Name)
    if (($names -contains "python.exe") -and ($names -contains "freefall-windows.exe")) { return $clock.Elapsed.TotalSeconds }
    if ($clock.Elapsed.TotalSeconds -gt 90) { throw "the engine and the native part did not start within 90 s" }
    Start-Sleep -Milliseconds 100
  }
}
function StopApp {
  Ours | Where-Object Name -eq "Tiller.exe" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $until = (Get-Date).AddSeconds(20)
  while (Ours) { if ((Get-Date) -gt $until) { throw "something is still running 20 s after the app ended" }; Start-Sleep -Milliseconds 200 }
}
function Summary($rows) {
  $cpu = $rows | Measure-Object cpuPercent -Average -Maximum
  $first = ($rows | Select-Object -First 5 | Measure-Object memoryMB -Average).Average
  $last = ($rows | Select-Object -Last 5 | Measure-Object memoryMB -Average).Average
  "CPU average {0:N2} %, highest {1:N2} %; memory {2:N0} MB at the start, {3:N0} MB at the end" -f $cpu.Average, $cpu.Maximum, $first, $last
}
foreach ($c in @(Todo "perf")) {
  if (-not $App) { Result $c "NOT TESTED" "no Tiller.exe found; give it with -App"; continue }
  if (Ours) { Result $c "NOT TESTED" "Tiller is already running; quit it first"; continue }
  $csv = "$Out\performance\$($c.id)_$(Stamp).csv"
  try {
    if ($c.auto -eq "perf:starts") {
      $times = foreach ($i in 1..10) { $s = StartApp; StopApp; [pscustomobject]@{ start = $i; seconds = [math]::Round($s, 2) } }
      $times | Export-Csv $csv -NoTypeInformation
      $m = $times | Measure-Object seconds -Average -Maximum
      $said = "10 of 10 starts. Average {0:N1} s, slowest {1:N1} s until the engine runs" -f $m.Average, $m.Maximum
    }
    else {
      StartApp | Out-Null
      Start-Sleep 30
      $rows = @(& $sampler (Split-Path $App) 5 ((Get-Date).AddMinutes($IdleMinutes)))
      $alive = @(Ours | ForEach-Object Name)
      StopApp
      $rows | Export-Csv $csv -NoTypeInformation
      if ($alive -notcontains "python.exe" -or $alive -notcontains "freefall-windows.exe") { throw "a part of Tiller ended while idle" }
      $said = "$IdleMinutes minutes. $(Summary $rows)"
      $cpu = ($rows | Measure-Object cpuPercent -Average).Average
      $first = ($rows | Select-Object -First 5 | Measure-Object memoryMB -Average).Average
      $last = ($rows | Select-Object -Last 5 | Measure-Object memoryMB -Average).Average
      if ($cpu -ge 3 -or ($last - $first) -ge 50) { throw "over the limit of 3 % or 50 MB: $said" }
    }
    Result $c "PASS" $said @{ log = @(Relative $csv) }
  }
  catch {
    $why = $_.Exception.Message
    Result $c "FAIL" $why @{ errors = $why; screenshot = @(Screenshot $c.id) }
    try { StopApp } catch { Write-Warning $_.Exception.Message }
  }
}

# ---- 4. by hand ----
$folders = @{ screenshot = "screenshots"; video = "screen-recordings"; audio = "audio" }
$types = @{ screenshot = "\.(png|jpe?g)$"; video = "\.(mp4|mov|mkv|webm)$"; audio = "\.(wav|mp3|m4a|flac|ogg)$" }
function AskFile($case, $kind) {
  while ($true) {
    $path = (Read-Host "  $kind file (or Enter for none)").Trim('"', ' ')
    if (-not $path) { return }
    if (-not (Test-Path $path -PathType Leaf) -or $path -notmatch $types[$kind]) { Write-Host "  Not a $kind file."; continue }
    if ((Get-Item $path).Length -eq 0) { Write-Host "  The file is empty."; continue }
    $file = "$Out\$($folders[$kind])\$($case.id)_$(Stamp)$([IO.Path]::GetExtension($path))"
    Copy-Item $path $file
    return (Relative $file)
  }
}
function StartRecording($arguments) {
  $i = New-Object Diagnostics.ProcessStartInfo "ffmpeg", "-hide_banner -loglevel error $arguments"
  $i.UseShellExecute = $false; $i.RedirectStandardInput = $true
  [Diagnostics.Process]::Start($i)
}
$consent = $false
if (-not $Auto) {
  foreach ($c in $cases) {
    if ($c.auto) { continue }
    if ($results.Contains($c.id) -and $results[$c.id].status -ne "NOT TESTED" -and $Redo -notcontains $c.id) { continue }
    Write-Host "`n== $($c.id)  $($c.name)" -ForegroundColor Cyan
    if ($c.needs) { Write-Host "Needs: $($c.needs)" }
    $n = 0; foreach ($s in $c.steps) { $n++; Write-Host "  $n. $s" }
    Write-Host "Expected: $($c.expect)"
    Write-Host "Evidence for a PASS: $($c.evidence -join ', ')"
    $go = Read-Host "Enter = begin, B = blocked here, S = skip, Q = stop"
    if ($go -eq "q") { break }
    if ($go -eq "s") { Result $c "NOT TESTED" "skipped by the tester"; continue }
    if ($go -eq "b") { Result $c "BLOCKED" (Read-Host "  What is missing"); continue }

    $evidence = @{ screenshot = @(); video = @(); audio = @() }
    $recordings = @(); $job = $null
    if (($Record -or $Microphone) -and -not $consent) {
      Write-Host "This records the desktop$(if ($Microphone) { ' and the microphone' }) between two Enter presses. Close private things. Speak only the test commands."
      $consent = (Read-Host "Type YES if everyone who will be seen or heard agrees") -ceq "YES"
    }
    if ($consent -and $Record) {
      $file = "$Out\screen-recordings\$($c.id)_$(Stamp).mp4"
      $recordings += @{ kind = "video"; file = $file; run = (StartRecording "-f gdigrab -framerate 15 -i desktop -c:v libx264 -preset veryfast -pix_fmt yuv420p -vf `"pad=ceil(iw/2)*2:ceil(ih/2)*2`" `"$file`"") }
    }
    if ($consent -and $Microphone -and $c.evidence -contains "audio") {
      $file = "$Out\audio\$($c.id)_$(Stamp).wav"
      $recordings += @{ kind = "audio"; file = $file; run = (StartRecording "-f dshow -i audio=`"$Microphone`" `"$file`"") }
    }
    if ($App -and $c.id -like "WIN-PERF-*") { $job = Start-Job $sampler -ArgumentList (Split-Path $App), 5, ((Get-Date).AddHours(3)) }
    Read-Host "Do the steps now. Press Enter when you see the result" | Out-Null
    if ($c.evidence -contains "screenshot") { $evidence.screenshot += Screenshot $c.id }
    foreach ($r in $recordings) {
      if (-not $r.run.HasExited) { $r.run.StandardInput.Write("q"); if (-not $r.run.WaitForExit(20000)) { $r.run.Kill() } }
      if ((Test-Path $r.file) -and (Get-Item $r.file).Length) { $evidence[$r.kind] += Relative $r.file } else { Write-Warning "no $($r.kind) was recorded" }
    }
    $logs = @()
    if ($job) {
      $rows = @(Receive-Job $job | Select-Object time, processes, cpuPercent, memoryMB); Remove-Job $job -Force
      if ($rows) {
        $csv = "$Out\performance\$($c.id)_$(Stamp).csv"
        $rows | Export-Csv $csv -NoTypeInformation
        $logs += Relative $csv
        Write-Host "  $(Summary $rows)"
      }
    }
    do { $status = @{ p = "PASS"; f = "FAIL"; b = "BLOCKED" }["$(Read-Host 'Result: P = as expected, F = not, B = could not be done')".ToLower()] } until ($status)
    $actual = ""
    while (-not $actual.Trim()) { $actual = Read-Host "  What happened (no keys, no private text)" }
    foreach ($kind in $c.evidence) {
      # The screenshot above cannot show Tiller itself, so a photo can be added.
      if ($kind -eq "screenshot" -or -not $evidence[$kind]) { $f = AskFile $c $kind; if ($f) { $evidence[$kind] += $f } }
      if ($status -eq "PASS" -and -not $evidence[$kind]) { $status = "NOT TESTED"; $actual = "No $kind, so not counted as passed. Tester saw: $actual" }
    }
    $appLog = "$env:APPDATA\Tiller\logs\tiller.log"
    if (Test-Path $appLog) { $copy = "$Out\logs\$($c.id)_$(Stamp).log"; Copy-Item $appLog $copy; $logs += Relative $copy }
    $errors = ""
    if ($status -eq "FAIL") { $errors = Read-Host "  Error text, if any" }
    Result $c $status $actual @{ screenshot = $evidence.screenshot; video = $evidence.video; audio = $evidence.audio; log = $logs; errors = $errors; notes = (Read-Host "  Notes") }
  }
}
foreach ($c in $cases) { if (-not $results.Contains($c.id)) { Result $c "NOT TESTED" "not reached in this run" } }

# ---- report, manifest, checksums ----
$count = $results.Values | Group-Object status | ForEach-Object { "$($_.Name): $($_.Count)" }
$show = $results.Values | Sort-Object id | Select-Object id, name, status, expected, actual, errors, notes, time, windows, appVersion,
  @{ n = "steps"; e = { $_.steps -join " / " } }, @{ n = "evidence"; e = { @($_.screenshot + $_.video + $_.audio + $_.log) -join ", " } }
$head = "<meta charset='utf-8'><title>Tiller on Windows</title><style>body{font:14px Segoe UI,sans-serif;margin:2rem}td,th{border:1px solid #999;padding:.3rem;vertical-align:top;text-align:left}table{border-collapse:collapse}</style>"
$facts = ($metadata.GetEnumerator() | ForEach-Object { "$($_.Key): $($_.Value -join ', ')" }) -join "`n"
$intro = "<h1>Tiller on Windows</h1><p>$($count -join ', ')</p><pre>$([Net.WebUtility]::HtmlEncode($facts))</pre>"
$show | ConvertTo-Html -Head $head -PreContent $intro | Set-Content "$Out\reports\results.html" -Encoding UTF8

$secret = "sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|gsk_[A-Za-z0-9]{20,}"
$leaks = @(Get-ChildItem $Out -Recurse -File -Include *.log, *.json, *.csv, *.html | Select-String -Pattern $secret -List | ForEach-Object Path)
$files = Get-ChildItem $Out -Recurse -File | Where-Object { $_.Name -notin "EVIDENCE_MANIFEST.csv", "SHA256SUMS.txt", "README.md" }
$owner = @{}
foreach ($r in $results.Values) { foreach ($f in @($r.screenshot + $r.video + $r.audio + $r.log)) { $owner[$f] = (@($owner[$f]) + $r.id | Where-Object { $_ }) } }
$files | ForEach-Object {
  $name = Relative $_.FullName
  [pscustomobject]@{ "Test ID" = ($owner[$name] -join " "); Filename = $name; Type = $name.Split("/")[0]; Size = $_.Length; "SHA-256" = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower() }
} | Export-Csv "$Out\EVIDENCE_MANIFEST.csv" -NoTypeInformation -Encoding UTF8
Get-ChildItem $Out -Recurse -File | Where-Object { $_.Name -notin "SHA256SUMS.txt", "README.md" } | ForEach-Object {
  "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $(Relative $_.FullName)"
} | Set-Content "$Out\SHA256SUMS.txt" -Encoding ASCII

Write-Host "`n$($count -join ', ')`nReport: $Out\reports\results.html"
if ($leaks) { Write-Host "STOP: these files may hold a key. Do not share them: $($leaks -join ', ')" -ForegroundColor Red; exit 1 }
$bad = @($cases | Where-Object { $_.auto -and $results[$_.id].status -notin "PASS", "BLOCKED" })
if ($Auto -and $bad) { Write-Host "Not passed: $(($bad | ForEach-Object id) -join ', ')"; exit 1 }
exit 0
