# Implementation plan

For anyone picking up the work. It says what is done, what is left, and in which order.

## Done

| Phase | Result | Checked by |
| --- | --- | --- |
| 1. Understand Freefall | [REVERSE_ENGINEERING.md](REVERSE_ENGINEERING.md) | - |
| 2. Desktop foundation | Electron app with four windows, tray, shortcuts | `npm run test:app` |
| 3. Brain | Started by the app, proved connection, restart after a crash | `engine.test.ts` |
| 4. Windows | Host process, hidden apps, opening apps, own safety check | Rust tests, type-check for Windows |
| 5. AI | Providers, checker, voice, Live, model test | Upstream tests, full chain with a local server |
| 6. Safety | Second gate, questions, stop, keys | [SECURITY_TEST_REPORT.md](SECURITY_TEST_REPORT.md) |
| 7. Extras | History, notes, saved models, MCP switch, diagnostics | App tests |
| 8. Packaging | Installer, portable version, checksums, Windows workflow | Built on macOS |

## Next, in this order

1. **Run the `Desktop` workflow on GitHub.** It is the first time this code meets Windows. Expect to fix things.
2. **Try it by hand on a Windows test PC.** Run `desktop/validation/validate.ps1`, or start with the short list below. All cases are in [WINDOWS_TEST_CASES.md](WINDOWS_TEST_CASES.md).
3. **Try each provider once with a real key**, and drop the *Experimental* label where it works.
4. **Get a code-signing certificate.** Without one, SmartScreen warns every user.
5. **Fix what people hit first.** Several displays at once and partial transcripts are the likely candidates.

## First hour on a real Windows PC

Use a test machine, with nothing open that matters.

- [ ] The installer runs, the app starts, and the demo completes
- [ ] The yellow border appears only during a request
- [ ] Tiller's own windows are missing from "What it saw"
- [ ] Share only Notepad. Then close Notepad: the request stops, and no full screen is shown
- [ ] Hide an app and share the whole display: its window is black
- [ ] Background types into Notepad while you work in another app
- [ ] A "Delete" button brings up the question, and Notepad keeps the focus
- [ ] Drive stops when you move the mouse
- [ ] In Drive, pressing the Windows key asks first, and nothing can be typed into a command window
- [ ] Esc twice stops a drag, and no button stays held
- [ ] Hold Ctrl + Space, speak, let go: the words arrive
- [ ] With display scaling at 150 %, the marker lands on the right spot
- [ ] After quitting, no `python.exe` or `freefall-windows.exe` is left
- [ ] Uninstalling removes the program and "Start with Windows"
