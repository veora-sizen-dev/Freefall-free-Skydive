# Tiller on Windows: architecture

For engineers working on the desktop app. Read [REVERSE_ENGINEERING.md](REVERSE_ENGINEERING.md) first if you do not know Freefall, and [SECURITY_DESIGN.md](SECURITY_DESIGN.md) before changing anything that acts.

## Processes

```
 Windows (React, sandboxed)          no keys, no Node, no network
        |  request / state  (validated IPC)
 Electron main                        settings, encrypted keys, tray, shortcuts
        |                        \
        |  JSON lines (stdio)      \  starts it with keys in its environment
        v                           v
 freefall-windows --host  <----->  Python brain
 capture, UI Automation,   WebSocket on 127.0.0.1, random port,
 input, Esc twice          both sides prove a secret
```

| Process | May do | May not do |
| --- | --- | --- |
| Windows (renderer) | Show state, ask for things on a fixed list | Read a key, open a network connection, send input |
| Electron main | Hold keys, start the other two | Capture the screen, send input |
| Native host (Rust) | Capture, read controls, act, stop | See a key, talk to anything but the brain |
| Brain (Python) | Plan, call the model provider | Touch the screen or the mouse |

**Why the host owns the session.** Capturing, checking and acting must happen next to each other. If they were in Electron, a busy interface could delay a stop. The host also keeps working rules even if the interface or the brain is wrong.

**Why Electron starts the brain.** The keys are in Electron. Passing them through the host would give one more process access to them.

## Where things are

| Path | What |
| --- | --- |
| `desktop/src/main/engine.ts` | Turns events into one state, and requests into operations. No Electron in it, so tests run it directly |
| `desktop/src/main/procs.ts` | Starts and stops the two processes, builds their settings |
| `desktop/src/main/store.ts` | Settings, encrypted keys, history, log |
| `desktop/src/main/index.ts` | Windows, tray, shortcuts, IPC |
| `desktop/src/renderer` | The interface: main window, companion, overlay, question |
| `clients/core/src/host.rs` | The host's operations and events |
| `clients/core/src/floor.rs` | The client's own safety check |
| `clients/windows/src/win` | The real Windows backends |

## The four windows

| Window | Takes focus | Takes clicks | Purpose |
| --- | --- | --- | --- |
| Main | yes | yes | Now, history and all settings |
| Companion | when you click it | yes | Type or talk, see the next step, Stop |
| Question | never | yes | Allow or refuse one action. It does not take focus, so the target app stays in front |
| Overlay | never | never | Shows where the next action lands, and what Guide draws |

All four are excluded from screen capture. The model never sees them, and the host refuses to act on them.

## One state

The engine keeps a single `State` object and sends it to every window when it changes. A window never works out on its own whether something is running. Its phases are the ones users see: Ready, Listening, Thinking, Planning, Executing, Waiting for confirmation, Paused, Completed, Error.

"Completed, not verified" appears when only the offline checker ran, because nobody checked the result.

## Starting, stopping and failing

- A restart first closes the session, then stops the brain, then starts the new one and connects. Connections are numbered, so a late answer about an old one is ignored.
- Both child processes exit when their input pipe closes. If the app crashes, nothing is left running.
- If the brain crashes, it is started again, at most three times a minute. Nothing that was running continues.
- If the host cannot start, the app says so and names the file an antivirus may have blocked.

## Capture

Nothing is captured while idle. A request starts capture, at most every 250 ms, and unchanged frames are not sent again. When the task ends, capture ends.

Coordinates from the host are physical pixels. Electron works in scaled units, so `index.ts` converts them for the overlay.
