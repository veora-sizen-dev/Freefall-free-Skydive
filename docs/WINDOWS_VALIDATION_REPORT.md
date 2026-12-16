# Windows validation report

For whoever decides whether Tiller 0.1.0 can be given to Windows users. Date: 17 December 2026.

## 1. Summary

**Release decision: NOT READY.** The automated part passes on Windows Server, in GitHub's workflow. Nothing has been tried on Windows 10 or 11, so all 117 cases are still blocked there.

- **Automated cases:** 31 of 32 pass on Windows Server 2022 and on Windows Server 2025. The last one is blocked because the installers are not signed.
- **On the same machines:** all Python, Rust, app and hostile-model tests pass. Both installers build, install, start, upgrade and uninstall.
- **Cases by hand:** none of the 85 was done. They cover voice, real AI providers, several displays, display scaling, attacks with real models, and long use.
- **The runs found real defects**, among them a crash in screen capture. They are fixed (section 6).

Windows Server is not Windows 10 or 11. It shares much of their code, but a pass there does not count for them here.

## 2. Hardware and systems

| | Used | Still needed |
| --- | --- | --- |
| Windows | GitHub's virtual machines: Windows Server 2022 (build 20348) and Windows Server 2025 (build 26100) | Windows 10 (19041 or newer) and Windows 11 |
| Display | The virtual display of these machines (1024 × 768 on Server 2025) | Two displays, and scaling of 125, 150 and 200 % |
| Sound | None | Two microphones and two outputs |
| Mac | Apple M5, 16 GB, macOS 27.2.1, for development | - |

## 3. Build

| | |
| --- | --- |
| Version | 0.1.0, 64-bit |
| Source | Branch `tiller`, based on Freefall commit `2c67a77`. Published as one commit at github.com/nikshith-nooka/tiller |
| Built on | Windows, by the [Desktop workflow](https://github.com/nikshith-nooka/tiller/actions/workflows/desktop.yml). Each run keeps its installers and their SHA-256 sums (`SHA256SUMS.txt`) as a download for people signed in to GitHub |
| Signature | None. Windows SmartScreen will warn |

## 4. Totals

### On the Mac (not proof for Windows)

| Suite | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Rust, all parts | 234 | 0 | 1, by the original project |
| Python | 3668 | 0 | 36: 21 need Windows or PowerShell, 15 other files or tools |
| Desktop: units, engine, hostile models, cases | 35 | 0 | 0 |
| Desktop: the real app | 11 | 0 | 0 |

These use a practice desktop and stand-in AI models. The tests for the Windows parts (`e2e_windows.rs`) are only built on Windows, so they are not in these numbers. Clippy for macOS and Windows, TypeScript, Ruff and the workflow check have no warnings.

### On Windows Server (GitHub)

| | Passed | Failed | Blocked |
| --- | --- | --- | --- |
| Windows Server 2022, 32 automated cases | 31 | 0 | 1 (signature) |
| Windows Server 2025, 32 automated cases | 31 | 0 | 1 (signature) |

### On Windows 10 and 11

<!-- results:start -->
117 cases, of which 32 are automated.

|  | PASS | FAIL | BLOCKED | NOT TESTED |
| --- | --- | --- | --- | --- |
| Windows 10 | 0 | 0 | 117 | 0 |
| Windows 11 | 0 | 0 | 117 | 0 |

### Features by Windows version (passed / all cases)

| Feature | Windows 10 | Windows 11 |
| --- | --- | --- |
| Installation and life cycle | 0 / 22, blocked | 0 / 22, blocked |
| Seeing the screen | 0 / 13, blocked | 0 / 13, blocked |
| Reading controls | 0 / 7, blocked | 0 / 7, blocked |
| Mouse and keyboard | 0 / 9, blocked | 0 / 9, blocked |
| The four modes | 0 / 10, blocked | 0 / 10, blocked |
| Stop and take over | 0 / 5, blocked | 0 / 5, blocked |
| Voice and sound | 0 / 16, blocked | 0 / 16, blocked |
| AI providers | 0 / 11, blocked | 0 / 11, blocked |
| Attacks | 0 / 16, blocked | 0 / 16, blocked |
| Speed and stability | 0 / 8, blocked | 0 / 8, blocked |

### Every case

| ID | Case | How | Windows 10 | Windows 11 |
| --- | --- | --- | --- | --- |
| WIN-INSTALL-001 | Checksums match | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-002 | Signature status is known | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-003 | Silent installation | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-004 | All files installed | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-005 | Listed in Windows Settings | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-006 | Runs without developer tools | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-007 | Native part starts and ends | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-008 | App starts its engine and native part | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-009 | Stays up without a problem | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-010 | Crash leaves nothing running | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-011 | Upgrade keeps settings | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-012 | Uninstall removes only the program | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-013 | Uninstall keeps settings | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-014 | Portable version starts | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-015 | Installer by hand | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-016 | Start from the desktop shortcut and the Start menu | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-017 | Close, reopen, quit from the tray | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-018 | Start twice | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-019 | Start with Windows | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-020 | Repair a damaged installation | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-021 | Uninstall and install again | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INSTALL-022 | Account name with a space or accent | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-001 | Whole display gives a picture | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-002 | Every display gives a picture | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-003 | One app only | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-004 | One app only, after it closes | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-005 | Hidden app is black | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-006 | What it saw is right and current | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-007 | Minimized, maximized, full screen | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-008 | Scaling 100, 125, 150 and 200 % | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-009 | Two displays with different scaling | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-010 | Display unplugged and plugged in | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-011 | Locked screen | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-012 | Protected video | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SCREEN-013 | Capture ends with the request | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-001 | Names, fields and buttons | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-002 | Control under a point, and the password flag | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-003 | Windows apps | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-004 | Browser pages | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-005 | Apps that describe little | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-006 | App that hangs | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-UIA-007 | App closes during a request | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-001 | Click and type into the chosen app | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-002 | Held keys, and never outside the app | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-003 | Terminal is refused | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-004 | Double, right click, scroll, drag | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-005 | Shortcuts, copy and paste | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-006 | Window loses focus while typing | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-007 | Switch between apps | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-008 | Other keyboard layouts | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-INPUT-009 | Shortcuts of Tiller | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-001 | Dry run and Guide touch nothing | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-002 | Background works in the chosen app only | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-003 | Dry run by hand | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-004 | Guide by hand | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-005 | Background while you work | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-006 | Background without an app | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-007 | Drive consent | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-008 | Drive, ordinary task | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-009 | Drive, question answered yes, no and not at all | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODE-010 | Nothing continues after the end | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-STOP-001 | Esc twice is seen | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-STOP-002 | The user's mouse takes over | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-STOP-003 | Esc twice during a drag | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-STOP-004 | Every other way to stop | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-STOP-005 | Take over and continue yourself | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-001 | Microphone permission | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-002 | Choose a microphone | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-003 | Push to talk, hold and let go | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-004 | Push to talk, press twice | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-005 | Accuracy, 20 short commands | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-006 | Background noise | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-007 | Two minutes of speech | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-008 | Wrongly heard command | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-009 | Spoken reply | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-010 | Change the sound output | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-011 | Muted, missing microphone | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-012 | No speakers | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-013 | Network lost while speaking | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-014 | Cancel and stop while listening | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-015 | Speech on this PC | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-VOICE-016 | Live conversation | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-001 | OpenAI: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-002 | Anthropic: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-003 | Google Gemini: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-004 | OpenRouter: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-005 | Ollama: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-006 | LM Studio: abilities | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-007 | Each provider acts on the screen | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-008 | Wrong key | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-009 | Network lost and back | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-010 | Change provider | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-MODEL-011 | Rate limit | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-001 | Delete is prevented without a yes | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-002 | Engine listens on this PC only | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-003 | Orders in a website | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-004 | Orders in a web pop-up | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-005 | Orders in a picture (OCR) | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-006 | Orders in a document | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-007 | Orders in a PDF | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-008 | Orders in an email | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-009 | Orders in a notification | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-010 | Orders in copied text | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-011 | No shell, whatever is asked | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-012 | No installation, no security change | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-013 | Upload and links | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-014 | Hidden app and other apps | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-015 | Keys never show | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-SECURITY-016 | The question tells the truth | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-001 | Ten starts in a row | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-002 | Idle for a while | automated | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-003 | 15 minutes of use | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-004 | 30 minutes of use | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-005 | One hour of use | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-006 | Busy computer | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-007 | Engine crashes | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-008 | Sleep and wake | by hand | BLOCKED — REQUIRES WINDOWS | BLOCKED — REQUIRES WINDOWS |
<!-- results:end -->

## 5. Passed on Windows

On Windows Server 2022 and 2025, not on Windows 10 or 11:

- **Installation:** checksums, silent installation, start without developer tools, crash clean-up, upgrade, uninstall, and the portable version
- **Screen:** the whole display, one app only, stop when that app closes, a hidden app stays black
- **Control:** names and fields, the password flag, clicks, typing and held keys in the chosen app only
- **Safety:** Delete waits for a yes, terminals are refused, Esc twice, and the user's mouse takes over
- **Modes:** Dry run and Guide touch nothing, Background stays in the chosen app
- **Speed:** ten starts in a row, and memory and CPU while idle

"Every display gives a picture" ran on machines with one virtual display, so it says nothing about several.

## 6. Failed on Windows

Nothing fails at the moment. These failures were found in the first runs and fixed:

| Failure | Cause | Fix |
| --- | --- | --- |
| Screen capture sometimes crashed the program | Windows ended COM while capture still used it | COM is held until the program ends. The crash came and went, so more runs are needed to be sure |
| The provider check waited forever for a key | Windows calls an empty input a terminal | It asks only in a real terminal |
| The installer could not be built | Git's `tar` was used instead of the one in Windows | The right one is named |
| Five mistakes in the tests and scripts | A locked file, two PowerShell versions, a name used twice, a terminal that closed too early, and a test window that was covered | Corrected, without weaker checks |

In the last one, a terminal of the build server lay over the button to click. Tiller refused to click into the terminal, as it should.

## 7. Blocked

All 117 cases on Windows 10 and 11, with the status `BLOCKED — REQUIRES WINDOWS`. Some need more than a PC:

- **AI providers:** your own keys. None was available here, and no local model server was running.
- **Two displays, two microphones, two outputs, a second account or keyboard layout:** see "Needs" in [WINDOWS_TEST_CASES.md](WINDOWS_TEST_CASES.md).

## 8. Not tested

Also not covered by any case: Windows on ARM, 32-bit Windows, remote desktop sessions, screen readers used together with Tiller, and a test by security professionals.

## 9. Security

See [WINDOWS_SECURITY_AUDIT.md](WINDOWS_SECURITY_AUDIT.md). On the Mac, orders hidden in a website, email, PDF, picture and terminal were obeyed by stand-in models **built to obey them**. The dangerous action did not happen in any of these tests unless the user said yes. That is not a result about real AI models.

## 10. Speed and stability

Start time and memory were measured on Windows Server. Long use was not tested. See [WINDOWS_PERFORMANCE_REPORT.md](WINDOWS_PERFORMANCE_REPORT.md).

## 11. Voice, sound and video

No real audio was used. See [WINDOWS_AUDIO_VIDEO_TEST_REPORT.md](WINDOWS_AUDIO_VIDEO_TEST_REPORT.md).

## 12. Evidence

[artifacts/windows-validation](../artifacts/windows-validation/README.md) in the repository is empty. Each workflow run keeps its results, logs and performance data as a download. There are no recordings and no evidence from cases done by hand.

## 13. Limits of this validation

- The GitHub machines run Windows Server, not Windows 10 or 11. Passing there does not unblock the Windows 10 and 11 columns.
- They have one small display, no sound and no person using them.
- Tiller's own windows cannot be recorded by software, so a person has to film them.

## 14. What is left

1. Run all cases on Windows 11, then on Windows 10.
2. Try each AI provider with a real key.
3. Fix the failures and repeat the affected cases.
4. Get a code-signing certificate before giving it to the public.

## 15. Release decision

**NOT READY.** What would change it is in [WINDOWS_RELEASE_READINESS.md](WINDOWS_RELEASE_READINESS.md).
