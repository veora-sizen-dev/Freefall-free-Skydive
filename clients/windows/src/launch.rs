//! `open "name"`: which app, folder or link a name means. Only what Windows
//! itself lists as an installed app, six known folders, and plain https
//! links. Never a path, arguments, or a program that runs typed commands.

/// Programs that run commands or change the system: the user opens these.
const NEVER: [&str; 22] = [
    "command prompt",
    "cmd",
    "powershell",
    "pwsh",
    "terminal",
    "windows terminal",
    "git bash",
    "git cmd",
    "wsl",
    "ubuntu",
    "debian",
    "kali linux",
    "registry editor",
    "regedit",
    "run",
    "task scheduler",
    "computer management",
    "services",
    "local security policy",
    "group policy",
    "system configuration",
    "disk cleanup",
];
const FOLDERS: [&str; 6] = ["desktop", "documents", "downloads", "pictures", "music", "videos"];

#[derive(Debug, Clone, PartialEq)]
pub enum Launch {
    /// The id of an entry in Windows' Apps folder.
    App(String),
    Folder(&'static str),
    Link(String),
}

fn plain(name: &str) -> String {
    let n = name.trim().to_lowercase();
    n.strip_suffix(".exe").unwrap_or(&n).to_string()
}

fn never(name: &str) -> bool {
    let n = plain(name);
    NEVER.iter().any(|w| n == *w)
        || [
            "powershell",
            "prompt",
            "uninstall",
            "terminal",
            "wsl",
            "cmd",
            "shell",
            "bash",
            "console",
            "ubuntu",
            "debian",
            "python",
            "idle",
            "node.js",
        ]
        .iter()
        .any(|w| n.contains(w))
}

/// `apps`: (display name, id) as Windows lists them.
pub fn resolve(name: &str, apps: &[(String, String)]) -> Result<Launch, String> {
    let name = name.trim();
    if let Some(rest) = name.strip_prefix("https://") {
        let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
        let safe = rest
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'<' | b'>' | b'\\' | b'^' | b'`' | b'|'));
        if !safe || host.is_empty() || host.contains(['@', '%']) || !host.contains('.') {
            return Err("bad_command: that link is not a plain https address".into());
        }
        return Ok(Launch::Link(name.to_string()));
    }
    if name.contains(['\\', '/', ':', '"', '|', '&', '<', '>']) {
        return Err("bad_command: open takes an app or folder name or an https link, not a path".into());
    }
    let want = plain(name);
    if let Some(f) = FOLDERS.iter().find(|f| **f == want || want == format!("{f} folder")) {
        return Ok(Launch::Folder(f));
    }
    if never(name) {
        return Err("bad_command: this app runs commands or changes the system; the user must open it".into());
    }
    // The exact name, or the only app whose name starts or ends with it
    // ("Word" for "Microsoft Word"). Two matches: the model must say which.
    let allowed = || apps.iter().filter(|(n, _)| !never(n));
    if let Some((_, id)) = allowed().find(|(n, _)| plain(n) == want) {
        return Ok(Launch::App(id.clone()));
    }
    let near: Vec<&(String, String)> = allowed()
        .filter(|(n, _)| {
            let n = plain(n);
            n.starts_with(&format!("{want} ")) || n.ends_with(&format!(" {want}"))
        })
        .collect();
    match near.as_slice() {
        [(_, id)] => Ok(Launch::App(id.clone())),
        [] => Err(format!("bad_command: no installed app named {name:?}")),
        many => {
            let names: Vec<&str> = many.iter().take(5).map(|(n, _)| n.as_str()).collect();
            Err(format!(
                "bad_command: several apps match {name:?}: {}",
                names.join(", ")
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_resolve_to_listed_apps_folders_and_https_links_only() {
        let apps: Vec<(String, String)> = [
            ("Microsoft Word", "word"),
            ("Notepad", "np"),
            ("Google Chrome", "chrome"),
            ("Visual Studio Code", "code"),
            ("Visual Studio 2022", "vs"),
            ("Windows PowerShell", "ps"),
            ("Uninstall Foo", "un"),
            ("Node.js command prompt", "nc"),
            ("IDLE (Python 3.13 64-bit)", "id"),
            ("Ubuntu 24.04 LTS", "ub"),
            ("Developer PowerShell for VS 2022", "dp"),
        ]
        .map(|(n, i)| (n.to_string(), i.to_string()))
        .into();
        let app = |id: &str| Ok(Launch::App(id.into()));
        assert_eq!(resolve("notepad.exe", &apps), app("np"));
        assert_eq!(resolve("Word", &apps), app("word"));
        assert_eq!(resolve("chrome", &apps), app("chrome"));
        assert_eq!(resolve("Downloads", &apps), Ok(Launch::Folder("downloads")));
        assert_eq!(
            resolve("https://example.com/a?b=c", &apps),
            Ok(Launch::Link("https://example.com/a?b=c".into()))
        );
        assert!(resolve("visual studio", &apps).unwrap_err().contains("several"));
        for bad in [
            "cmd",
            "PowerShell",
            "Windows PowerShell",
            "cmd.exe",
            "Uninstall Foo",
            "Node.js command prompt",
            "IDLE (Python 3.13 64-bit)",
            "Ubuntu 24.04 LTS",
            "Developer PowerShell for VS 2022",
            "C:\\Windows\\System32\\calc.exe",
            "notepad & calc",
            "\\\\host\\share\\x",
            "file:///c:/x",
            "http://example.com",
            "https://user@example.com",
            "https://",
            "javascript:alert(1)",
            "https://a.com/\" --x",
            "Nothing",
            "ms-settings:privacy",
        ] {
            assert!(resolve(bad, &apps).is_err(), "{bad}");
        }
    }
}
