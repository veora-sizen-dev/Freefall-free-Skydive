# Windows performance report

For whoever judges whether Tiller is fast and stable enough. Date: 17 December 2026.

**There are no measurements from Windows 10 or 11 yet.** The table shows those as `BLOCKED — REQUIRES WINDOWS`. The first numbers come from GitHub's Windows Server machines. Mac numbers are left out.

## Windows Server, 16 December 2026

Virtual machines with 4 cores and 16 GB, [run 7](https://github.com/nikshith-nooka/tiller/actions/runs/49906276329).

| | Windows Server 2022 | Windows Server 2025 |
| --- | --- | --- |
| Ten starts | All worked. Average 0.6 s, slowest 0.7 s | All worked. Average 0.7 s, slowest 0.7 s |
| Memory after 30 seconds | 537 MB | 558 MB |
| Memory after 3 more idle minutes | 240 MB | 254 MB |
| CPU while idle | Too small to measure (0.00 %) | Average 0.06 %, highest 0.20 % |

- The start time ends when the engine and the native part are running as programs. It does not show when the app can be used.
- Windows counts CPU time in steps of about 16 ms. That is about 0.08 % per measurement here, so smaller loads can show as zero. Both values are far below the limit of 3 %.

## Windows 10 and 11

| Case | What is measured | Limit | Result |
| --- | --- | --- | --- |
| WIN-PERF-001 | Ten starts, until the engine runs | All ten start | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-002 | Idle load, 5 minutes (3 in the workflow) | Average CPU under 3 %, memory grows by less than 50 MB | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-003 | 15 minutes of use | No crash, memory settles | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-004 | 30 minutes, different apps | The same | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-005 | 60 minutes, with voice | The same | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-006 | Stop on a busy computer | Within a second | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-007 | The engine is ended by force | Starts again, does not continue the task | BLOCKED — REQUIRES WINDOWS |
| WIN-PERF-008 | Sleep and wake | The request stopped, the next one works | BLOCKED — REQUIRES WINDOWS |

## How it is measured

`validate.ps1` adds up all processes in Tiller's folder every 5 seconds: CPU as a share of the whole computer, and working memory. Shared memory is counted once per process, so the total is a little too high. The first two cases run by themselves. During the others the script measures while you use the app. The rows go to `artifacts/windows-validation/performance`.

The limits are our own starting values. Adjust them after the first real measurements.
