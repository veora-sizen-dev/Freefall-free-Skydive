//! The real OS behind `--host`.

use freefall_client_core::backend::Capture;
use freefall_client_core::host::{Connect, Opened, Os};
use freefall_client_core::protocol::Mode;
use serde_json::{Value, json};
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;

use super::{backends, capture, find_target, monitor::Monitor, probe};
use crate::winlist;

pub struct WinOs;

impl Os for WinOs {
    fn connect(&mut self, c: &Connect) -> Result<Opened, String> {
        if let Some(app) = &c.app
            && c.excluded.iter().any(|x| winlist::exe_matches(app, x))
        {
            return Err(format!("{app} is on your excluded list. Remove it there first."));
        }
        let target = c.app.as_deref().map(find_target).transpose()?;
        if let Some(t) = target
            && Some(t.pid) == probe::parent_pid()
        {
            return Err("This app cannot control its own windows.".into());
        }
        let backends = backends(target, c.mode == Mode::Background, c.excluded.clone())?;
        // Without the hooks, Esc twice and takeover cannot work: no session.
        let monitor = Monitor::start()?;
        Ok(Opened {
            backends,
            target,
            user: Box::new(move || monitor.drain()),
        })
    }

    fn apps(&mut self) -> Vec<Value> {
        let own = probe::parent_pid();
        let mut seen = Vec::new();
        let mut out = Vec::new();
        for (h, w) in probe::windows() {
            let title = probe::title(probe::hwnd(h));
            if !w.on_screen || title.is_empty() || Some(w.owner.pid) == own || seen.contains(&w.owner.pid) {
                continue;
            }
            seen.push(w.owner.pid);
            if let Some(path) = probe::image_path(w.owner.pid) {
                let name = winlist::file_name(&path);
                let shell = ["explorer.exe", "TextInputHost.exe"]
                    .iter()
                    .any(|s| name.eq_ignore_ascii_case(s));
                if !(shell && title == "Program Manager") && !name.eq_ignore_ascii_case("TextInputHost.exe") {
                    out.push(json!({"name": name, "title": title}));
                }
            }
        }
        out
    }

    fn displays(&mut self) -> Vec<Value> {
        let Ok(c) = capture::WinCapture::new(None, Vec::new()) else {
            return Vec::new();
        };
        (c.displays().iter())
            .map(|d| json!({"id": d.id, "width": d.width_pt, "height": d.height_pt, "origin": d.origin}))
            .collect()
    }

    fn keys_down(&mut self, vks: &[u16]) -> bool {
        // SAFETY: GetAsyncKeyState only reads key state.
        vks.iter().all(|vk| unsafe { GetAsyncKeyState(*vk as i32) } < 0)
    }
}
