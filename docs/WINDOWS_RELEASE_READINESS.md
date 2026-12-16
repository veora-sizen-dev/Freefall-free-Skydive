# Windows release readiness

For whoever decides on the release. Date: 17 December 2026, version 0.1.0.

## Decision: NOT READY

Tiller controls the mouse and keyboard of its users, and it has only run on Windows Server, in automated tests. Do not give it to anyone except a tester with a test computer.

## What each step needs

| Decision | Needs | Now |
| --- | --- | --- |
| CONDITIONALLY READY | The workflow is green. All automated cases pass on Windows 11 | Partly met: they pass on Windows Server, but have not run on Windows 11 |
| READY FOR LIMITED BETA | All cases for stop, modes, attacks, installation and input pass on Windows 10 and 11, with evidence. One AI provider passes with a real key. No open high or medium security problem | Not met: one medium problem is open |
| READY FOR PUBLIC RELEASE | Every case passes or is accepted in writing. Signed installer. Review by security professionals | Not met |

## Checklist

- [x] Compiles for Windows, installers built
- [x] All automated tests pass
- [x] Serious problems from the code review fixed
- [x] Test script, cases and workflow prepared
- [x] Workflow passes on Windows Server 2022 and 2025
- [ ] Automated cases on Windows 11 and Windows 10
- [ ] Cases by hand, with evidence
- [ ] A real AI provider tried
- [ ] Real voice tried
- [ ] Installer signed
