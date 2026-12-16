# Evidence from Windows

**Nothing has been collected yet.** No Tiller test has run on Windows, so these folders are empty.

`desktop/validation/validate.ps1` fills them on a Windows test computer. It also writes `EVIDENCE_MANIFEST.csv` (test ID, file, type, size, SHA-256) and `SHA256SUMS.txt` here. How to run it: [WINDOWS_TEST_CASES.md](../../docs/WINDOWS_TEST_CASES.md).

| Folder | What goes there |
| --- | --- |
| `screenshots` | `WIN-SCREEN-006_2026-12-16_14-30-00.png` |
| `screen-recordings`, `audio` | Recordings, named the same way |
| `logs` | Output of each test, and Tiller's own log after each case |
| `test-results` | `results.json`, with every field of every case |
| `performance` | CPU and memory every 5 seconds, start times |
| `reports` | `results.html`, to read in a browser |
| `metadata` | The computer, Windows version, program versions and git commit |

Pictures here can show a whole desktop. Look through them before you share or commit them.
