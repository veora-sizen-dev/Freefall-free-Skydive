# How Freefall works

This is what we learned from reading Freefall at commit `2c67a77` before building Tiller on it. It is for engineers who will change either one. Freefall is MIT licensed, copyright its contributors.

## The parts

| Part | Size | What it does |
| --- | --- | --- |
| `src/freefall` (Python, "the brain") | 25,800 lines | Plans, checks risk, keeps the task list, talks to model providers |
| `app` (Swift) | 32,000 lines | The macOS app: capture, Accessibility, input, the interface |
| `clients` (Rust) | 24,100 lines | Windows and Linux clients. One shared core plus a backend per system |
| `protocol/freefall-protocol.v1.json` | one schema | Every message between a client and the brain |

The brain never touches the screen or the mouse itself when a client is connected. The client captures and acts. The brain only sees what the client sends.

## One request, from start to end

1. The client opens a WebSocket to `127.0.0.1`, sends `session.create` with its mode, platform and displays, and gets `session.created`.
2. It sends frames as binary media messages. Each one has a `media.frame.meta` event with the capture time, size and screen region. It also sends a numbered table of the controls it can see.
3. The user's text goes in as `input.text.append`, speech as audio chunks.
4. The planner model gets the newest frame, the task, the control table and recent results. It answers in plain lines, one command per line: `press #4`, `click 640 360`, `type "hello"`.
5. Each line is parsed as soon as it is complete, so the first action can run while the model is still writing the rest.
6. The safety gate scores every line. It allows it, asks the user (`confirm.request`), or blocks it.
7. Allowed lines go to the client in `computer.commands`. The client maps frame pixels to desktop pixels, checks the target again, acts, and returns `computer.command.results`.
8. A decision model judges from a new frame whether the step is done. If not, the planner goes again.

## Ideas worth keeping

- **Lines instead of JSON.** A short line is complete early, easy to check, and a half-written one never runs.
- **Two models.** A large one plans. A small one answers yes or no questions, such as "is this risky?" and "is this done?".
- **Numbered controls.** `press #4` goes through the accessibility API. It needs no pointer and does not miss when a window moves.
- **Frames tie to actions.** A command names the frame it was planned on, and the client refuses it if that frame's mapping is gone.
- **Fakes at every system boundary.** Capture, accessibility, input and process identity are traits with fakes, so almost all behaviour is tested on any computer.

## The safety gate

Rules run before any model is asked, and a rule cannot be overruled by one. They cover dangerous shell text, Windows shell commands, key combinations such as Win+R, and words in many languages on buttons that send, delete, pay or sign in. Only then does the decision model score what is left. If it cannot answer, the action needs the user.

## What was missing for a Windows product

| Gap in the upstream Windows client | What Tiller does |
| --- | --- |
| Command line only | A desktop app in `desktop/` |
| Drive mode refused, because there was no way to ask for consent | Consent in the app, then passed to the client |
| Confirmations always denied | A question window, with answers returned to the client |
| `open` did nothing | Opens installed apps, six known folders and `https` links, never a path or a shell |
| Any local program could connect to the brain | A secret per start, proved in both directions |
| The gate ran only in the brain | A second, independent check in the client, right before acting |
| No way to hide an app | Hidden apps are painted black before the picture is encoded |
| Drawings were ignored | An overlay window draws them |

## Limits we inherit

- Push to talk has no partial transcripts in protocol v1. Only Live mode sends them.
- A transcript reaches the model as text even when speech was recognised on the PC.
- Background mode reaches only apps that expose controls through UI Automation, or that accept posted window messages.
