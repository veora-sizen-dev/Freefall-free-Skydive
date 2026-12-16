# Feature parity

What upstream Freefall does on macOS, and where Tiller stands on Windows.

**Status words.** *Full*: built and tested. *Full in code*: complete, compiles for Windows, and its logic is tested, but the part that talks to Windows has not run. *Partial*: works, with a gap named in the table. *Experimental*: built, but not proven with the real service or a real desktop. *None*: not built.

> **No row has been tried on Windows 10 or 11 yet.** The automated tests pass on Windows Server 2022 and 2025. "Full in code" rows with `e2e_windows.rs` passed there.

## Voice

| Feature | Original implementation | Windows implementation | Status | Test coverage |
| --- | --- | --- | --- | --- |
| Push to talk | Global tap, hold Ctrl + Space | Global shortcut, hold or toggle, any combination | Partial: letting go is seen only on Windows, not tested there | Key mapping unit test |
| Speech to text in the cloud | OpenAI, Gemini, DeepSeek | OpenAI, Gemini | Experimental: no real key was used | Upstream provider tests |
| Speech to text on the device | ONNX models | The same models, bundled runtime | Experimental: never loaded on Windows | Upstream tests |
| Local Whisper server | 127.0.0.1 only | Same, checked in the app too | Full | Address tests in the app and the brain |
| Partial transcripts | In the Mac app's own pipeline | Live mode only | None for push to talk: the protocol does not send them | - |
| Languages | Hint or detection | Same | Full | Upstream tests |
| Spoken replies | System voices, OpenAI | Voices on the PC only. Cut off when you speak | Partial: not heard on Windows | - |
| Live conversation | Gemini, OpenAI | Same | Experimental | Upstream tests with fakes |

## Seeing the screen

| Feature | Original implementation | Windows implementation | Status | Test coverage |
| --- | --- | --- | --- | --- |
| Capture | ScreenCaptureKit | Windows Graphics Capture | Full in code | Pure parts on any system. Real capture in `e2e_windows.rs` |
| Only changed frames | Yes | Yes, and nothing at all while idle | Full | Host and session tests |
| Several displays | Yes | Choose one display | Partial: one display per session | Unit tests |
| One app only (Private) | Window filter | One capture per window, the rest black. Stops if it cannot | Full in code | Session and frame tests |
| Hidden apps | `--exclude-app` | Painted black before encoding, and never acted on | Full in code | Frame tests, `e2e_windows.rs` |
| Controls on screen | Accessibility API | UI Automation | Full in code | Unit tests, `e2e_windows.rs` |

## Acting

| Feature | Original implementation | Windows implementation | Status | Test coverage |
| --- | --- | --- | --- | --- |
| Dry run | Yes | Default mode | Full | Full-chain test |
| Background | Accessibility, then events to the app | UI Automation, then messages to that window. Needs one chosen app | Full in code | Session tests, `e2e_windows.rs` |
| Drive | Real pointer, opt-in | `SendInput`, opt-in, you can take over | Experimental | Session tests with fakes |
| Guide | Points and draws | Overlay window, refuses every action | Full | Session and app tests |
| Click, type, keys, scroll, drag | Yes | Yes | Full in code | Line, plan and session tests |
| Open an app, folder or link | Yes | Installed apps, six folders, `https` links. Links always ask. Needs Drive | Full in code | `launch.rs` and session tests |
| Ask before risky actions | Brain's gate | The same gate, plus a second check in the client | Full | `floor.rs`, hostile model test |
| Instant commands | No model needed | Same, through the same checks | Full | Upstream tests |
| Check the result | Decision model | Same | Full | Full-chain test |

## Models

| Feature | Original implementation | Windows implementation | Status | Test coverage |
| --- | --- | --- | --- | --- |
| OpenAI, Anthropic, Gemini, OpenRouter | Yes | Yes | Experimental: no real key was used | Upstream tests with recorded answers |
| Ollama, LM Studio, vLLM | Yes | Yes | Experimental: no real server was used | Upstream tests |
| OpenAI-compatible server | Yes | Yes | Full for the chat format | Full-chain test against a local server |
| DeepSeek, ChatGPT plan, Gemini Computer Use | Yes | In the brain, not offered in the app | None | - |
| Separate checker model | Yes | Yes | Full | Configuration test |
| Saved models | Choice in settings | Up to 20, one click to switch | Full | - |
| Test a model | `doctor` | "Test the model" button | Full | Command run by hand with the demo, without a key and with no server |
| Offline demo | Yes | Yes, labelled "not verified" | Full | Full-chain and app tests |

## Around it

| Feature | Original implementation | Windows implementation | Status | Test coverage |
| --- | --- | --- | --- | --- |
| Task queue | Yes | Yes | Full | Upstream tests |
| History | Timing logs | Steps and times, typed text only counted, can be played back | Full | Unit and app tests |
| Notes per app | Yes | Yes | Full | App test |
| MCP server | Yes | Off by default, same checks | Partial: the app only switches it on | Upstream tests, off-switch test |
| Headless client | `freefall-windows` | Unchanged | Full in code | Upstream tests |
| Diagnostics | `freefall doctor` | A page and a report without keys | Full | App test |
| Benchmarks, replay of timing logs | `freefall bench`, `replay` | Unchanged, command line only | Partial: no page in the app | Upstream tests |
| Update check | Signed manifest | None. Install a newer version by hand | None | - |
| Installer | DMG, MSI | NSIS and portable, unsigned | Partial: installs, starts, upgrades and uninstalls on Windows Server | Workflow installs and removes it |
