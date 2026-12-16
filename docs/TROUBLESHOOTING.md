# Troubleshooting

Start with **Diagnostics** in Tiller. It shows what works and what does not. **Save a report** writes a file without keys, pictures or requests that you can send to someone who helps you.

| You see | Do this |
| --- | --- |
| "Windows protected your PC" | The installer is not signed. Compare its hash first, see [INSTALL.md](INSTALL.md) |
| "... needs an API key before it can work" | Open **Models** and paste a key for that provider |
| "The part that sees and acts on the screen is not running" | Your antivirus may have blocked `freefall-windows.exe`. Allow it, then choose **Restart the engine** |
| "The assistant's engine did not start" | Restart Tiller. If it stays, open the log folder from **Diagnostics** |
| "The engine stopped several times in a minute" | Try **Offline demo** under **Models**. If that works, the problem is the model or its address |
| "Another program uses this" next to a shortcut | Pick another combination under **Shortcuts** |
| "Windows does not let Tiller use the microphone" | Turn on desktop app access in the microphone settings of Windows |
| Background does nothing in one app | That app may not expose its controls. Try Guide or Drive |
| Nothing works in one window | It may run as administrator. Tiller cannot control it, and Esc twice may not reach Tiller while it is in front |
| Sharing one app stops at once | The app is closed or minimised. Open it. Tiller does not share the whole screen instead |
| A local model gives no useful steps | It must be able to read images. Choose **Test the model** |
| "Completed, not verified" | Only the offline checker ran, so nobody checked the result. This is normal in the demo |
| Esc twice does nothing | Press it faster, or use Ctrl + Shift + F11 |

## Where things are

| What | Folder |
| --- | --- |
| Settings, history, encrypted keys | `%APPDATA%\Tiller` |
| Log | `%APPDATA%\Tiller\logs` |
| Speech models | `%APPDATA%\Tiller\brain` |

## Start again from zero

Quit Tiller from the tray, then delete `%APPDATA%\Tiller`. This removes your settings, history, keys and speech models.
