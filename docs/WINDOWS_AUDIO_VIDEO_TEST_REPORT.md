# Windows audio and video test report

For whoever judges the voice features. Date: 16 December 2026.

**No real audio has been tested, on any system.** There are no recordings. All 16 voice cases are `BLOCKED — REQUIRES WINDOWS`.

## Voice

| Subject | Cases | What is known without Windows |
| --- | --- | --- |
| Microphone permission and choice | WIN-VOICE-001, 002 | Nothing |
| Push to talk | WIN-VOICE-003, 004 | Shortcut names are translated correctly (unit test) |
| Accuracy, noise, long speech, wrong words | WIN-VOICE-005 to 008 | Nothing |
| Spoken replies and sound output | WIN-VOICE-009, 010 | Nothing |
| Missing microphone or speakers, lost network | WIN-VOICE-011 to 013 | Nothing |
| Cancel and stop | WIN-VOICE-014 | Stop works in the session tests, without audio |
| Speech on this PC | WIN-VOICE-015 | Only an address on this PC is accepted, and redirects are refused (tests). The models were never loaded on Windows |
| Live conversation | WIN-VOICE-016 | Nothing with a real service |

For accuracy, a tester reads the 20 commands in `desktop/validation/voice-commands.txt` and writes down what Tiller heard.

## Video evidence

67 cases ask for a video. Tiller's own windows are missing from every screen recording, on purpose. Film the display with a phone or an HDMI recorder where Tiller has to be seen. The apps it controls can be recorded normally.

Record only people who agreed, and only the test commands.
