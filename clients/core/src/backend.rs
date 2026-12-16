//! The OS seams. Each client implements these for its platform; `fakes`
//! implements them for tests on any OS.

use crate::plan::PlannedEvent;
use crate::privacy::{AxNode, CapturePlan, ProcessProbe, TargetBinding, WindowInfo};
use crate::protocol::{AxElement, DisplayInfo, Mode};

/// One encoded frame.
#[derive(Debug, Clone)]
pub struct Frame {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// The process the pixels came from: Some(binding) for a Private-mode
    /// frame built only from that process's windows, None for full screen.
    pub owner: Option<TargetBinding>,
}

pub trait Capture {
    /// Re-read the display layout before bounds are used for a frame
    /// (#748). Default: no-op for backends that already read live
    /// coordinates (X11) or cannot change (portal snapshots). The session
    /// calls this at the top of every capture cycle.
    fn refresh(&mut self) {}
    fn displays(&self) -> Vec<DisplayInfo>;
    /// `[x, y, w, h]` of a display in global points.
    fn display_bounds(&self, display: u32) -> Option<[f64; 4]>;
    /// Top-level windows with their owning process (for Private mode).
    fn windows(&self) -> Vec<WindowInfo>;
    /// Capture what `plan` allows: its region, masked to `plan.keep` when set.
    /// Windows: Windows.Graphics.Capture (per window in Private mode).
    /// Linux: X11 per-window capture, or the ScreenCast portal on Wayland.
    fn grab(&mut self, display: u32, plan: &CapturePlan) -> Result<Frame, String>;
}

#[derive(Debug, Clone, PartialEq)]
pub enum AxAction {
    Press,
    Focus,
    Insert(String),
}

/// Where a command is about to act.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Spot {
    /// A point on the desktop, global pixels.
    Point(f64, f64),
    /// Whatever has the keyboard focus (of the bound app in Background mode).
    Focus,
}

/// What is there, read from the OS right before acting. Local only: it is
/// shown to the user in a question and never sent to the brain.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Seen {
    /// Names of the control and of the button, link or item around it.
    pub names: Vec<String>,
    /// Text of the dialog the control is in ("Delete 3 files?").
    pub dialog: Option<String>,
    /// The program's file name, for example "outlook.exe".
    pub app: Option<String>,
    pub password: bool,
    /// Whether text can be typed there. None: not known. Outside a text field
    /// a letter can be a command ("y" for Yes, "#" to delete a mail).
    pub field: Option<bool>,
    /// The agent must never act here: its own app, or one the user excluded.
    pub blocked: Option<String>,
}

pub trait Accessibility {
    /// What `spot` would act on now. The default knows nothing, so only the
    /// key and text rules apply. An error makes the client ask the user.
    fn seen(&mut self, _spot: Spot, _target: Option<TargetBinding>) -> Result<Seen, String> {
        Ok(Seen::default())
    }
    /// The same for a numbered element of the last tree. None: the backend
    /// knows no more than the table says.
    fn seen_element(&mut self, _target: TargetBinding, _element: &AxElement) -> Result<Option<Seen>, String> {
        Ok(None)
    }
    /// The bound target's accessibility tree, rects in pixels of the frame
    /// that shows `region` at `frame` size. Reads only that process.
    /// Windows: UI Automation. Linux: AT-SPI.
    fn tree(&mut self, target: TargetBinding, region: [f64; 4], frame: [u32; 2]) -> Result<Vec<AxNode>, String>;
    /// Act on an element without the pointer (invoke, focus, set value).
    /// Returns the `observed.via` value: ax-press, ax-focus, ax-insert, ax-value.
    fn act(&mut self, target: TargetBinding, element: &AxElement, action: &AxAction) -> Result<&'static str, String>;
}

pub trait Input {
    /// `input_backend` in session.create.
    fn name(&self) -> &'static str;
    /// Post events. Background mode delivers to `target` only (no pointer
    /// takeover); drive mode posts system input. Returns `observed.via`.
    fn post(
        &mut self,
        events: &[PlannedEvent],
        mode: Mode,
        target: Option<TargetBinding>,
    ) -> Result<&'static str, String>;
    /// Open an app, a known folder or a web link by name (Drive mode only).
    /// Never a path, arguments or a shell command.
    fn open(&mut self, _name: &str) -> Result<&'static str, String> {
        Err("bad_command: this client cannot open apps or folders yet".into())
    }
    /// Keys and buttons the agent holds down now (`plan::Held::names`). A
    /// backend that posts system input tracks them, leaves them out of its
    /// "user holds a modifier" check, and lets go of them in `release_all`.
    fn held(&self) -> Vec<String> {
        Vec::new()
    }
    /// Let go of everything the agent holds; returns what was released. The
    /// session calls it on Esc twice, user takeover, a failed post, `release
    /// all` and exit. A backend whose post fails part way through also
    /// releases before returning the error.
    fn release_all(&mut self) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
    /// Let go as a stop does (Esc twice, takeover, a failed post, exit): a
    /// held mouse button first goes back to where it went down
    /// (`Held::let_go_events`), so the control it was dragged onto does not
    /// fire. Backends that hold a button override it.
    fn let_go(&mut self) -> Result<Vec<String>, String> {
        self.release_all()
    }
}

/// Every OS seam a client needs, boxed so the session is OS-neutral.
pub struct Backends {
    pub capture: Box<dyn Capture>,
    pub ax: Box<dyn Accessibility>,
    pub input: Box<dyn Input>,
    pub probe: Box<dyn ProcessProbe>,
}
