//! Opens what [`crate::launch`] resolved, through the Windows shell.

use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music,
    FOLDERID_Pictures, FOLDERID_Videos, IEnumShellItems, IShellItem, KF_FLAG_DEFAULT, SHGetKnownFolderItem,
    SHGetKnownFolderPath, SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{HSTRING, PCWSTR, PWSTR, w};

use crate::launch::{Launch, resolve};

fn err(what: &'static str) -> impl Fn(windows::core::Error) -> String {
    move |e| format!("open: {what}: {e}")
}

/// Takes a string the shell allocated.
unsafe fn take(p: PWSTR) -> String {
    // SAFETY: a valid wide string from the shell, freed once.
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}

/// (name, id) of every installed app, desktop and Store.
fn apps() -> Result<Vec<(String, String)>, String> {
    // SAFETY: COM is initialized on this thread; every item is owned here.
    unsafe {
        let folder: IShellItem =
            SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None).map_err(err("the app list"))?;
        let items: IEnumShellItems = folder
            .BindToHandler(None, &BHID_EnumItems)
            .map_err(err("the app list"))?;
        let mut out = Vec::new();
        loop {
            let mut one = [None];
            if items.Next(&mut one, None).is_err() {
                break;
            }
            let Some(item) = one[0].take() else { break };
            let name = |kind: SIGDN| item.GetDisplayName(kind).map(|p| take(p));
            if let (Ok(n), Ok(id)) = (name(SIGDN_NORMALDISPLAY), name(SIGDN_PARENTRELATIVEPARSING)) {
                out.push((n, id));
            }
        }
        Ok(out)
    }
}

pub fn open(name: &str) -> Result<&'static str, String> {
    let file = match resolve(name, &apps()?)? {
        Launch::Link(url) => url,
        Launch::App(id) => format!("shell:AppsFolder\\{id}"),
        Launch::Folder(f) => {
            let id = match f {
                "desktop" => &FOLDERID_Desktop,
                "documents" => &FOLDERID_Documents,
                "downloads" => &FOLDERID_Downloads,
                "pictures" => &FOLDERID_Pictures,
                "music" => &FOLDERID_Music,
                _ => &FOLDERID_Videos,
            };
            // SAFETY: the returned string is freed by `take`.
            unsafe { take(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(err("the folder"))?) }
        }
    };
    let file = HSTRING::from(file);
    // SAFETY: null-terminated strings that outlive the call; no arguments.
    let r = unsafe { ShellExecuteW(None, w!("open"), &file, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if r.0 as isize <= 32 {
        return Err(format!(
            "bad_command: Windows could not open {name:?} (code {})",
            r.0 as isize
        ));
    }
    Ok("hid-events")
}
