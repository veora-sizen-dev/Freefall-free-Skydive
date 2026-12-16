# Known limitations

For people who install Tiller, and for anyone deciding whether it is ready for them. The most important ones come first.

## Not proven yet

- **It has never run on Windows 10 or 11.** Automated tests pass on Windows Server 2022 and 2025. Voice, several displays, display scaling and everyday apps have not been tried on Windows. What is missing, and how to test it, is in [WINDOWS_VALIDATION_REPORT.md](WINDOWS_VALIDATION_REPORT.md).
- **No AI provider was tried with a real key.** OpenAI, Anthropic, Gemini, OpenRouter, Ollama and LM Studio use Freefall's code and its recorded tests. An OpenAI-compatible server was tested with a local stand-in.
- **Speech was not tried with real audio.** The speech models have not been loaded on Windows.
- **The installer is not signed,** so Windows SmartScreen will warn you. The checksum shows a damaged download. It protects against a swapped file only if you got it from another place than the installer.

## Safety limits

- **Tiller reads the name of a control to decide whether to ask.** A pay button labelled "Next" may not bring up a question from the second check. The model's own risk check may still catch it.
- **It asks more often than you may like.** File Explorer, the Start menu, Windows Settings, the Windows key, every web link, every file window and most keys outside a text field need a yes. That is on purpose, because each can start a program or send data.
- **It will not work in terminals, the registry editor, or programs run by Python or Node.** A harmless program whose file is `python.exe` is refused too.
- **The list of programs that run commands is not complete.** Hide any other such program under Privacy.
- **Web pages see what Tiller types and clicks on them.** Do not point it at sites you do not trust.
- **It cannot act in windows that run as administrator**, on the sign-in screen, or in permission prompts. Windows blocks this, and Tiller does not try to get around it.

- **In a Windows that is not in English**, file windows are recognised by the words on their buttons only, not by their title.

## Recording Tiller

- **Screen recorders and screenshots do not show Tiller's windows.** Tiller hides them so that the model never sees its own controls. To show the app to someone, film the display or use an HDMI recorder.

## Seeing the screen

- One display per session. To work on another, choose it under Privacy.
- Programs that block screenshots appear black.
- Programs that do not describe their controls to Windows, such as many games and drawing programs, can only be used by position, in Drive.
- Password boxes are not read, but the picture shows what Windows shows: dots, unless you reveal the password.

## Acting

- **Background works best in standard Windows programs.** Some programs ignore messages sent to a window that is not in front. Drive works there, but uses your pointer.
- Background cannot open apps, because that would take the screen.
- Drive is experimental.
- Opening an app works only for installed apps that Windows lists. If two match, the model has to say which one.

## Voice

- Push to talk shows the text after you let go, not while you speak. Live shows it as you go.
- Spoken replies use the voices installed on the PC.
- Even with voice on this PC, the **text** goes to the model you chose. For a fully local setup, choose a local model as well.

## Not in the app

- DeepSeek, ChatGPT plan sign-in and Gemini Computer Use. The brain supports them, but the app does not offer them.
- A page for benchmarks and for replaying timing logs. Use the command line.
- Automatic updates. Install a newer version over the old one.
- Windows on ARM and 32-bit Windows.
