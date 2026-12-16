# Build Tiller

For developers. The interface and all tests run on Windows, macOS and Linux. Only Windows can capture and control a real desktop; elsewhere the app uses a practice desktop.

## Set up

You need Node 24 or newer, [uv](https://docs.astral.sh/uv/), and Rust (the version is in `.github/workflows/ci.yml`).

```
uv venv --python 3.13 .venv
uv pip install -e ".[dev]"
cd clients && cargo build -p freefall-windows
cd ../desktop && npm ci
npm start
```

| Variable (development only) | Effect |
| --- | --- |
| `TILLER_FAKE=1` | Use the practice desktop on Windows too |
| `TILLER_DATA=path` | Keep settings and keys in another folder |
| `FREEFALL_PYTHON=path` | Use another Python for the brain |

## Test

| Command | Where | What it covers |
| --- | --- | --- |
| `npm run typecheck` | `desktop` | Types |
| `npm test` | `desktop` | Units, the full chain with the real brain and host, and the hostile-model test |
| `npm run test:app` | `desktop` | The real app and every page. Set `TILLER_SHOTS=dir` to keep pictures |
| `cargo test --workspace` | `clients` | The client, its safety check, and the protocol. Set `FREEFALL_PYTHON` for the tests that start the brain |
| `python -m pytest` | top folder | The brain |
| `FREEFALL_WINDOWS_E2E=1 cargo test -p freefall-windows --test e2e_windows` | `clients`, Windows only | Real capture, UI Automation and input against a fixture window |

No test touches your real desktop, except the last one, which opens its own window. Run that one on a test machine.

## Build the installer

On Windows, in `desktop`:

```
npm run dist
```

This type-checks, builds the app, prepares `stage/`, and writes the installer, the portable version and `SHA256SUMS.txt` to `desktop/release`. `stage/` holds the embeddable Python from python.org (checked against a fixed hash), the brain with its hash-locked packages, the native host and the licences.

On macOS or Linux it works the same way if `cargo-zigbuild` and `zig` are on the path and the Rust target `x86_64-pc-windows-gnu` is installed. The release build should come from Windows.

## Sign it

Builds are unsigned unless you give electron-builder a certificate:

```
$env:WIN_CSC_LINK = "C:\path\certificate.pfx"
$env:WIN_CSC_KEY_PASSWORD = "..."
npm run dist
```

Check the result with `Get-AuthenticodeSignature`. Do not call a build signed unless the status is `Valid`.

With a certificate, electron-builder also signs the bundled `python.exe`, which replaces the signature of the Python Software Foundation.

## Release a new version

1. Change `version` in `desktop/package.json`.
2. Run all tests, then the **Desktop** workflow on GitHub. It also installs and removes the installer on a real Windows machine. Then run `desktop/validation/validate.ps1` on Windows 10 and Windows 11, and put the results in the report with `node validation/report.mjs results.json`.
3. Publish the installer together with `SHA256SUMS.txt`.

There is no automatic update.
