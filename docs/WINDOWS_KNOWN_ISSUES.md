# Windows known issues

For testers and developers. Date: 17 December 2026. Limits that are on purpose are in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). Security issues are in [WINDOWS_SECURITY_AUDIT.md](WINDOWS_SECURITY_AUDIT.md).

## Open

| Issue | Effect | Next step |
| --- | --- | --- |
| Never run on Windows 10 or 11 | Unknown problems are likely | Run the cases on a test PC |
| The guided part of the test script was never used | The questions, recordings and evidence files may need fixes | First tester |
| Not signed | SmartScreen warns, some companies block it | Get a certificate |
| A hanging program can delay a stop | Keys may stay held for seconds | Measure with WIN-UIA-006, then set a time limit |
| More questions than before in Background | In programs that draw their own controls, typing and Enter ask each time | Find the focused control inside the window on a real PC |
| Uninstalling keeps settings, history and encrypted keys | They stay in `%APPDATA%\Tiller` | On purpose. Delete the folder to remove them |

## Fixed in this round

| Issue | Cause | Before | After |
| --- | --- | --- | --- |
| Risky keys, uploads and drags went through without a question | The second check looked only at Enter, Space and clicks | Passed without a question | Ask. See the security audit |
| "y" in a dialog passed while No had the focus | The check read the focused control, not what the key does | New test failed | Test passes |
| The workflow did not start for this branch, and hid failures | Wrong branch filter. PowerShell reports only the last command | Never ran | Runs and reports every failure |
| Screen capture sometimes crashed | COM ended while capture still used it | Crashes on both servers | None since the fix |
| The provider check hung without a terminal | Windows calls an empty input a terminal | Timed out | Reports "blocked" |
| The hostile model tests used an outdated host program | Only one test file built it | Tests failed | It is built once before all tests |
| The portable version saved a temporary path for "Start with Windows" | It used the unpacked program | Would not start after a restart | Uses the real file, **not tested** |
