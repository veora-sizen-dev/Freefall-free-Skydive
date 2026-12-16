# Install Tiller

You need 64-bit Windows 10 version 2004 (build 19041) or newer, or Windows 11, and about 800 MB of disk space. You do not need Python or Node.

> **This build is not signed and has not yet been tried on Windows 10 or 11, only on Windows Server.** Use a test computer or a virtual machine first. See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Install

1. Check the file. In PowerShell, run `Get-FileHash .\Tiller-Setup-0.1.0-x64.exe` and compare the result with the line in `SHA256SUMS.txt`.
2. Open the installer. Windows SmartScreen may say "Windows protected your PC", because the file has no signature. Choose **More info**, then **Run anyway**, but only if the hash matched.
3. Follow the steps. It installs for your account only and does not ask for administrator rights.

`Tiller-Portable-0.1.0-x64.exe` runs without installing. It unpacks itself each time, so it starts slower.

## First start

1. Read what Tiller sees and hears, and agree to it.
2. Choose a model. **Offline demo** needs no key and no network. For any other provider, paste your own API key.
3. Type a request in the small bar at the bottom of the screen.

Tiller starts in **Dry run**: it plans every step and touches nothing. Change the mode on the **Now** page when you are ready.

## Permissions

| What | Where | Needed for |
| --- | --- | --- |
| Microphone | Windows Settings > Privacy & security > Microphone > Let desktop apps access your microphone | Voice only |
| Screen capture | Nothing to switch on. Windows draws a yellow border around what is captured | Everything |
| Controlling apps | Nothing to switch on. Apps that run as administrator cannot be controlled | Background and Drive |

## Stop it

Press **Esc twice within one second**. You can also press Ctrl + Shift + F11, or use any Stop button or the tray icon.

## Update and remove

Run a newer installer over the old one. Your settings stay.

To remove Tiller, use Windows Settings > Apps. Your settings, history and encrypted keys stay in `%APPDATA%\Tiller`. Delete that folder too if you want them gone, or delete the keys in the app first.
