//! End to end on a real Windows desktop (the windows-latest runner): the real
//! backends against the Win32 fixture app and the real brain with a scripted
//! fake model. Private mode, background mode: the client reads the fixture's
//! UI Automation tree, the scripted planner types into the Name field and
//! presses the button by element number, and the fixture reports the press.
//! Also: a full-screen frame, and the hooks seeing Esc twice.
//!
//! The tests named `real_*` were added for Tiller: real mouse and keyboard in
//! Drive, what an excluded app looks like in a real frame, every display,
//! takeover, modes that must not act, a real console window, the host program.
//!
//! These inject input and capture the screen, so they only run when
//! FREEFALL_WINDOWS_E2E=1 (CI sets it); elsewhere they return at once. With
//! it set, the Private-mode test needs FREEFALL_PYTHON pointing at a Python
//! with the brain installed, and fails without it rather than skipping.
#![cfg(windows)]

use std::cell::RefCell;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::rc::Rc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use freefall_client_core::backend::{Accessibility, AxAction, Capture, Frame, Spot};
use freefall_client_core::privacy::{self, AxNode, CapturePlan, CaptureScope, TargetBinding, WindowInfo};
use freefall_client_core::protocol::{AxElement, BrainEvent, DisplayInfo, Mode};
use freefall_client_core::safety::{Decision, InputArbiter};
use freefall_client_core::transport::WsTransport;
use freefall_client_core::{Client, ClientConfig};
use freefall_windows::{CLIENT_NAME, win};

const SECRET: &str = "fixture-secret-7f3a";

fn enabled() -> bool {
    if std::env::var("FREEFALL_WINDOWS_E2E").as_deref() != Ok("1") {
        eprintln!("skipped: set FREEFALL_WINDOWS_E2E=1 on a Windows desktop you can give to the test");
        return false;
    }
    true
}

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

struct Proc(Child);

impl Drop for Proc {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn lines(child: &mut Child) -> Receiver<String> {
    let (tx, rx) = channel();
    let out = child.stdout.take().unwrap();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    rx
}

/// The real brain with the scripted fake model, reading its replies from `script`.
/// Only called once `enabled()`: with FREEFALL_WINDOWS_E2E=1 a missing
/// FREEFALL_PYTHON fails the test, so a CI step without it cannot pass by
/// skipping.
fn brain(script: &PathBuf) -> (Proc, String) {
    let python = std::env::var("FREEFALL_PYTHON")
        .expect("FREEFALL_WINDOWS_E2E=1 needs FREEFALL_PYTHON: a Python with the brain installed");
    let root = repo();
    let data = root.join(".scratch").join("fake-brain-windows");
    std::fs::create_dir_all(&data).unwrap();
    let mut child = Command::new(python)
        .arg(root.join("clients").join("scripts").join("fake_brain.py"))
        .args(["--provider", "fake:scripted", "--data-dir"])
        .arg(&data)
        .current_dir(&root)
        .env("FREEFALL_FAKE_SCRIPT_FILE", script)
        .env_remove("OPENAI_API_KEY")
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("GEMINI_API_KEY")
        .env_remove("OPENROUTER_API_KEY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("start the fake brain");
    let rx = lines(&mut child);
    let line = rx
        .recv_timeout(Duration::from_secs(30))
        .expect("fake brain printed no port");
    let port = line
        .trim()
        .strip_prefix("PORT ")
        .unwrap_or_else(|| panic!("fake brain said {line:?}"))
        .to_string();
    (Proc(child), format!("ws://127.0.0.1:{port}/v1/session"))
}

struct Fixture {
    _proc: Proc,
    pid: u32,
    out: Receiver<String>,
}

fn fixture() -> Fixture {
    let mut child = Command::new(env!("CARGO_BIN_EXE_freefall-fixture"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start the fixture");
    let out = lines(&mut child);
    let ready = out.recv_timeout(Duration::from_secs(10)).expect("fixture not ready");
    let pid = ready
        .strip_prefix("ready pid=")
        .and_then(|p| p.parse().ok())
        .unwrap_or_else(|| panic!("{ready:?}"));
    Fixture {
        _proc: Proc(child),
        pid,
        out,
    }
}

/// Records every tree the real backend returns.
struct RecordingAx {
    inner: Box<dyn Accessibility>,
    trees: Rc<RefCell<Vec<Vec<AxNode>>>>,
    reads: Rc<RefCell<Vec<TargetBinding>>>,
}

impl Accessibility for RecordingAx {
    fn tree(&mut self, target: TargetBinding, region: [f64; 4], frame: [u32; 2]) -> Result<Vec<AxNode>, String> {
        self.reads.borrow_mut().push(target);
        let t = self.inner.tree(target, region, frame)?;
        self.trees.borrow_mut().push(t.clone());
        Ok(t)
    }
    fn act(&mut self, target: TargetBinding, element: &AxElement, action: &AxAction) -> Result<&'static str, String> {
        self.inner.act(target, element, action)
    }
}

/// Owner, width and height of one captured frame.
type FrameRecord = (Option<TargetBinding>, u32, u32);

/// Records the owner and size of every frame.
struct RecordingCapture {
    inner: Box<dyn Capture>,
    frames: Rc<RefCell<Vec<FrameRecord>>>,
}

impl Capture for RecordingCapture {
    fn displays(&self) -> Vec<DisplayInfo> {
        self.inner.displays()
    }
    fn display_bounds(&self, display: u32) -> Option<[f64; 4]> {
        self.inner.display_bounds(display)
    }
    fn windows(&self) -> Vec<WindowInfo> {
        self.inner.windows()
    }
    fn grab(&mut self, display: u32, plan: &CapturePlan) -> Result<Frame, String> {
        let f = self.inner.grab(display, plan)?;
        assert_eq!(&f.jpeg[..2], &[0xFF, 0xD8], "a JPEG");
        self.frames.borrow_mut().push((f.owner, f.width, f.height));
        Ok(f)
    }
}

fn values(nodes: &[AxNode], out: &mut Vec<String>) {
    for n in nodes {
        out.extend(n.value.clone());
        out.extend(n.title.clone());
        out.extend(n.label.clone());
        values(&n.children, out);
    }
}

#[test]
fn private_background_session_types_and_presses_through_ui_automation() {
    if !enabled() {
        return;
    }
    let script = repo().join(".scratch").join("windows-e2e-script.txt");
    std::fs::create_dir_all(script.parent().unwrap()).unwrap();
    std::fs::write(&script, "done \"nothing yet\"\n").unwrap();
    let (_brain, url) = brain(&script);
    win::init().unwrap();
    let fx = fixture();

    let deadline = Instant::now() + Duration::from_secs(10);
    let target = loop {
        match win::find_target("freefall-fixture") {
            Ok(t) => break t,
            Err(e) if Instant::now() > deadline => panic!("{e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    assert_eq!(target.pid, fx.pid);

    // A Background session: focus-stealing UIA actions are refused (#747);
    // typing (SetValue) and pressing (Invoke) still run.
    let mut b = win::backends(Some(target), true, Vec::new()).unwrap();
    let trees = Rc::new(RefCell::new(Vec::new()));
    let reads = Rc::new(RefCell::new(Vec::new()));
    let frames = Rc::new(RefCell::new(Vec::new()));
    b.ax = Box::new(RecordingAx {
        inner: b.ax,
        trees: trees.clone(),
        reads: reads.clone(),
    });
    b.capture = Box::new(RecordingCapture {
        inner: b.capture,
        frames: frames.clone(),
    });

    let mut cfg = ClientConfig::new(CLIENT_NAME);
    cfg.mode = Mode::Background;
    cfg.scope = CaptureScope::Private {
        display: 1,
        binding: target,
        name: "freefall-fixture".into(),
    };
    assert_eq!(cfg.platform.as_deref(), Some("windows"));
    let t = WsTransport::connect(&url, Duration::from_secs(5)).unwrap();
    let mut c = Client::new(cfg, t, b);
    c.start(Duration::from_secs(10)).unwrap();
    assert!(c.capture_once().unwrap(), "first Private-mode frame: {:?}", c.log);

    // Number the elements exactly as the client did, then script the planner.
    let (owner, w, h) = *frames.borrow().last().unwrap();
    assert_eq!(owner, Some(target), "Private-mode frames come from the target only");
    let tree = trees.borrow().last().unwrap().clone();
    let (table, _) = privacy::element_table(&tree, target, [w, h]);
    let field = table
        .iter()
        .find(|e| e.role == "field")
        .unwrap_or_else(|| panic!("no field in {table:?}"));
    let button = table
        .iter()
        .find(|e| e.title.as_deref() == Some("Press me"))
        .unwrap_or_else(|| panic!("no button in {table:?}"));
    assert_eq!(
        table.iter().filter(|e| e.role == "field").count(),
        1,
        "the password field is never listed: {table:?}"
    );
    std::fs::write(
        &script,
        format!(
            "type #{} \"hello from freefall\"\npress #{}\ndone \"typed and pressed\"\n",
            field.n.unwrap(),
            button.n.unwrap()
        ),
    )
    .unwrap();

    c.send_text("fill in the name and press the button").unwrap();
    let deadline = Instant::now() + Duration::from_secs(40);
    let mut last = Instant::now();
    loop {
        assert!(
            Instant::now() < deadline,
            "task did not finish: {:?} {:?}",
            c.results,
            c.log
        );
        if let Some(BrainEvent::TaskUpdated(t)) = c.pump(Duration::from_millis(100)).unwrap()
            && t.state == "done"
        {
            break;
        }
        if last.elapsed() > Duration::from_millis(500) {
            c.capture_once().unwrap();
            last = Instant::now();
        }
    }
    let via: Vec<String> = c
        .results
        .iter()
        .map(|r| r.observed.as_ref().map(|o| o["via"].to_string()).unwrap_or_default())
        .collect();
    assert!(c.results.iter().all(|r| r.ok), "{:?}", c.results);
    assert!(via.iter().any(|v| v.contains("ax-value")), "{via:?}");
    assert!(via.iter().any(|v| v.contains("ax-press")), "{via:?}");
    let pressed = fx
        .out
        .recv_timeout(Duration::from_secs(5))
        .expect("the fixture saw no press");
    assert_eq!(pressed, "pressed name=hello from freefall");

    // Privacy: the secret never left the client, nothing else was read.
    let mut seen = Vec::new();
    for t in trees.borrow().iter() {
        values(t, &mut seen);
    }
    assert!(
        !seen.iter().any(|v| v.contains(SECRET)),
        "the password field was read: {seen:?}"
    );
    assert!(reads.borrow().iter().all(|r| *r == target));
    assert!(frames.borrow().iter().all(|(o, _, _)| *o == Some(target)));
}

/// The client's own check reads the real controls: the button's name, the
/// password flag, and an excluded app is blocked and painted black.
#[test]
fn the_clients_check_reads_controls_and_an_excluded_app_is_hidden() {
    if !enabled() {
        return;
    }
    win::init().unwrap();
    let fx = fixture();
    let deadline = Instant::now() + Duration::from_secs(10);
    let target = loop {
        match win::find_target("freefall-fixture") {
            Ok(t) => break t,
            Err(e) if Instant::now() > deadline => panic!("{e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    assert_eq!(target.pid, fx.pid);
    let mut b = win::backends(Some(target), false, Vec::new()).unwrap();
    let window = b
        .capture
        .windows()
        .into_iter()
        .find(|w| w.owner == target)
        .unwrap()
        .rect;
    // Walk a grid over the window: frames and layouts differ between runners.
    let mut button = None;
    let mut password = None;
    for gy in 1..20 {
        for gx in 1..20 {
            let (x, y) = (
                window[0] + window[2] * gx as f64 / 20.0,
                window[1] + window[3] * gy as f64 / 20.0,
            );
            let Ok(s) = b.ax.seen(Spot::Point(x, y), Some(target)) else {
                continue;
            };
            if s.names.iter().any(|n| n == "Press me") {
                button = Some((x, y, s));
            } else if s.password {
                password = Some(s);
            }
        }
    }
    let (x, y, seen) = button.expect("the button is found by a point");
    assert_eq!(seen.app.as_deref(), Some("freefall-fixture.exe"));
    assert!(!seen.password && seen.blocked.is_none(), "{seen:?}");
    let password = password.expect("the password field is found by a point");
    assert!(!format!("{password:?}").contains(SECRET), "its value is never read");

    let mut b = win::backends(None, false, vec!["freefall-fixture".into()]).unwrap();
    assert!(b.ax.seen(Spot::Point(x, y), None).unwrap().blocked.is_some());
}

#[test]
fn full_screen_capture_sends_the_primary_display() {
    if !enabled() {
        return;
    }
    // Each step is logged first, so a crash in native code names its call.
    eprintln!("capture e2e: backends");
    win::init().unwrap();
    let mut b = win::backends(None, false, Vec::new()).unwrap();
    let bounds = b.capture.display_bounds(1).unwrap();
    eprintln!("capture e2e: display 1 is {bounds:?}, grabbing");
    let plan = privacy::plan_capture(&CaptureScope::FullScreen { display: 1 }, bounds, &[]).unwrap();
    let f = b.capture.grab(1, &plan).unwrap();
    eprintln!("capture e2e: frame {}x{}", f.width, f.height);
    assert_eq!(&f.jpeg[..2], &[0xFF, 0xD8]);
    assert_eq!(f.owner, None);
    assert!(f.width as f64 <= bounds[2] && f.width <= 1920 && f.height > 0);
}

#[test]
fn the_hooks_see_the_users_escape_twice_and_ignore_the_agents() {
    if !enabled() {
        return;
    }
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VK_ESCAPE,
    };
    let monitor = win::monitor::Monitor::start().unwrap();
    let esc = |extra: usize| {
        let key = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_ESCAPE,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: extra,
                },
            },
        };
        let inputs = [key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)];
        // SAFETY: two initialized keyboard records.
        unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
        std::thread::sleep(Duration::from_millis(50));
    };
    // The agent's own Esc (tagged) twice: ignored.
    esc(freefall_windows::keys::EXTRA_INFO);
    esc(freefall_windows::keys::EXTRA_INFO);
    std::thread::sleep(Duration::from_millis(200));
    let mut a = InputArbiter::new();
    let decisions: Vec<Decision> = monitor.drain().into_iter().map(|e| a.observe(e, true)).collect();
    assert!(!decisions.is_empty(), "the hooks saw nothing");
    assert!(decisions.iter().all(|d| *d == Decision::Ignore), "{decisions:?}");
    // The same keys untagged (as if the user pressed them): Esc twice stops everything.
    esc(0);
    esc(0);
    std::thread::sleep(Duration::from_millis(200));
    let decisions: Vec<Decision> = monitor.drain().into_iter().map(|e| a.observe(e, true)).collect();
    assert!(decisions.contains(&Decision::KillAll), "{decisions:?}");
    // And still after the monitor put its hooks in again, each key once.
    std::thread::sleep(Duration::from_millis(2500));
    esc(0);
    std::thread::sleep(Duration::from_millis(200));
    let once = monitor.drain();
    assert!(!once.is_empty(), "the hooks are gone");
    let mut a = InputArbiter::new();
    assert!(
        once.into_iter().all(|e| a.observe(e, true) != Decision::KillAll),
        "one Esc counted twice"
    );
}

/// Drive mode is not reachable from the binary yet (runner.rs refuses it);
/// this drives the real input backend directly on the runner's desktop.
#[test]
fn drive_holds_are_tracked_released_and_kept_on_the_target() {
    if !enabled() {
        return;
    }
    use freefall_client_core::plan::PlannedEvent;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    win::init().unwrap();
    let fx = fixture();
    let deadline = Instant::now() + Duration::from_secs(10);
    let target = loop {
        match win::find_target("freefall-fixture") {
            Ok(t) => break t,
            Err(e) if Instant::now() > deadline => panic!("{e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    assert_eq!(target.pid, fx.pid);
    let mut b = win::backends(Some(target), false, Vec::new()).unwrap();
    // SAFETY: reads key state only.
    let lshift_down = || unsafe { GetAsyncKeyState(0xA0) } < 0;

    // Full screen drive: hold shift, then a second post is not blocked by
    // the agent's own shift (the modifier guard leaves it out).
    let hold = [PlannedEvent::KeyDown { key: "shift".into() }];
    assert_eq!(b.input.post(&hold, Mode::Drive, None).unwrap(), "hid-events");
    assert!(lshift_down());
    assert_eq!(b.input.held(), ["shift"]);
    assert!(
        b.input
            .post(&[PlannedEvent::Sleep { ms: 1 }], Mode::Drive, None)
            .is_ok(),
        "own hold is not the user's"
    );
    // Esc twice, takeover and exit all go through release_all.
    assert_eq!(b.input.release_all().unwrap(), ["shift"]);
    assert!(!lshift_down(), "shift is up again");
    assert!(b.input.held().is_empty());

    // Private mode drive: a point far outside the fixture's window is refused
    // before anything is sent (the fixture sits at 120,120, 440x200).
    let away = [
        PlannedEvent::MouseMove { x: 5.0, y: 5.0 },
        PlannedEvent::MouseDown {
            button: freefall_client_core::lines::Button::Left,
        },
    ];
    assert!(
        b.input
            .post(&away, Mode::Drive, Some(target))
            .unwrap_err()
            .contains("off_target_window")
    );
    assert!(b.input.held().is_empty(), "nothing went down");
}

// ---- Tiller: what only a real desktop can show

fn bound(fx: &Fixture) -> TargetBinding {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match win::find_target("freefall-fixture") {
            Ok(t) => {
                assert_eq!(t.pid, fx.pid);
                return t;
            }
            Err(e) if Instant::now() > deadline => panic!("{e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// Middle of the fixture's button (or its Name field), in desktop pixels.
fn middle(b: &mut freefall_client_core::backend::Backends, target: TargetBinding, role: &str) -> (f64, f64) {
    middle_of(b, target, role, "")
}

fn middle_of(
    b: &mut freefall_client_core::backend::Backends,
    target: TargetBinding,
    role: &str,
    title: &str,
) -> (f64, f64) {
    let r = b
        .capture
        .windows()
        .into_iter()
        .find(|w| w.owner == target)
        .unwrap()
        .rect;
    let tree = b.ax.tree(target, r, [r[2] as u32, r[3] as u32]).unwrap();
    let (table, _) = privacy::element_table(&tree, target, [r[2] as u32, r[3] as u32]);
    let e = table
        .iter()
        .find(|e| e.role == role && e.title.as_deref().unwrap_or_default().starts_with(title))
        .unwrap_or_else(|| panic!("no {role} in {table:?}"));
    let [x, y, w, h] = [e.x, e.y, e.w, e.h];
    (r[0] + x as f64 + w as f64 / 2.0, r[1] + y as f64 + h as f64 / 2.0)
}

fn click_at(x: f64, y: f64) -> [freefall_client_core::plan::PlannedEvent; 3] {
    use freefall_client_core::lines::Button::Left;
    use freefall_client_core::plan::PlannedEvent::{MouseDown, MouseMove, MouseUp};
    [MouseMove { x, y }, MouseDown { button: Left }, MouseUp { button: Left }]
}

/// Average brightness (0 to 255) of part of a JPEG, read back with WIC.
fn brightness(jpeg: &[u8], part: [u32; 4]) -> f64 {
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat24bppBGR, IWICImagingFactory, WICConvertBitmapSource,
        WICDecodeMetadataCacheOnLoad,
    };
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    // SAFETY: COM is initialized by win::init; the buffers outlive the calls.
    unsafe {
        let f: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).unwrap();
        let s = f.CreateStream().unwrap();
        s.InitializeFromMemory(jpeg).unwrap();
        let d = f
            .CreateDecoderFromStream(&s, std::ptr::null(), WICDecodeMetadataCacheOnLoad)
            .unwrap();
        let img = WICConvertBitmapSource(&GUID_WICPixelFormat24bppBGR, &d.GetFrame(0).unwrap()).unwrap();
        let (mut w, mut h) = (0, 0);
        img.GetSize(&mut w, &mut h).unwrap();
        let stride = w * 3;
        let mut px = vec![0u8; (stride * h) as usize];
        img.CopyPixels(std::ptr::null(), stride, &mut px).unwrap();
        let [x1, y1, x2, y2] = part;
        assert!(x2 <= w && y2 <= h && x1 < x2 && y1 < y2, "{part:?} in {w}x{h}");
        let mut sum = 0u64;
        for y in y1..y2 {
            sum += px[(y * stride + x1 * 3) as usize..(y * stride + x2 * 3) as usize]
                .iter()
                .map(|v| *v as u64)
                .sum::<u64>();
        }
        sum as f64 / ((x2 - x1) * (y2 - y1) * 3) as f64
    }
}

#[test]
fn real_drive_clicks_and_types_into_the_chosen_app() {
    if !enabled() {
        return;
    }
    use freefall_client_core::plan::PlannedEvent::Unicode;
    win::init().unwrap();
    let fx = fixture();
    let target = bound(&fx);
    let mut b = win::backends(Some(target), false, Vec::new()).unwrap();
    let (x, y) = middle(&mut b, target, "field");
    b.input.post(&click_at(x, y), Mode::Drive, Some(target)).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let text = "Grüße 日本 42";
    b.input
        .post(&[Unicode { text: text.into() }], Mode::Drive, Some(target))
        .unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let (x, y) = middle(&mut b, target, "button");
    b.input.post(&click_at(x, y), Mode::Drive, Some(target)).unwrap();
    let pressed = fx.out.recv_timeout(Duration::from_secs(5)).expect("no press arrived");
    assert_eq!(pressed, format!("pressed name={text}"));
    assert!(b.input.held().is_empty());
}

#[test]
fn real_excluded_app_is_black_in_the_picture() {
    if !enabled() {
        return;
    }
    win::init().unwrap();
    let fx = fixture();
    let target = bound(&fx);
    std::thread::sleep(Duration::from_millis(500)); // painted
    let grab = |excluded: Vec<String>| {
        let mut b = win::backends(None, false, excluded).unwrap();
        let bounds = b.capture.display_bounds(1).unwrap();
        let plan = privacy::plan_capture(&CaptureScope::FullScreen { display: 1 }, bounds, &[]).unwrap();
        let f = b.capture.grab(1, &plan).unwrap();
        let r = b
            .capture
            .windows()
            .into_iter()
            .find(|w| w.owner == target)
            .unwrap()
            .rect;
        let s = f.width as f64 / bounds[2];
        let part = [
            (r[0] - bounds[0]) * s + 4.0,
            (r[1] - bounds[1]) * s + 4.0,
            (r[0] - bounds[0] + r[2]) * s - 4.0,
            (r[1] - bounds[1] + r[3]) * s - 4.0,
        ];
        brightness(&f.jpeg, part.map(|v| v as u32))
    };
    // First the excluded picture: building backends twice in one process is
    // not how the client runs, so a failure there must not hide this result.
    let hidden = grab(vec!["freefall-fixture".into()]);
    assert!(hidden < 8.0, "the excluded app can be seen: brightness {hidden}");
    let shown = grab(Vec::new());
    assert!(
        shown > 80.0,
        "the app is not in an ordinary picture: brightness {shown}"
    );
}

#[test]
fn real_private_capture_stops_when_the_app_is_gone() {
    if !enabled() {
        return;
    }
    win::init().unwrap();
    let fx = fixture();
    let target = bound(&fx);
    let mut b = win::backends(Some(target), true, Vec::new()).unwrap();
    let bounds = b.capture.display_bounds(1).unwrap();
    let scope = CaptureScope::Private {
        display: 1,
        binding: target,
        name: "freefall-fixture".into(),
    };
    let plan = privacy::plan_capture(&scope, bounds, &b.capture.windows()).unwrap();
    assert_eq!(b.capture.grab(1, &plan).unwrap().owner, Some(target));
    drop(fx); // the app ends
    std::thread::sleep(Duration::from_millis(500));
    assert!(b.capture.grab(1, &plan).is_err(), "a picture after the app ended");
    assert!(
        privacy::plan_capture(&scope, bounds, &b.capture.windows()).is_err(),
        "a plan after the app ended"
    );
    println!("CHECKED");
}

#[test]
fn real_every_display_gives_a_picture() {
    if !enabled() {
        return;
    }
    win::init().unwrap();
    let mut b = win::backends(None, false, Vec::new()).unwrap();
    let displays = b.capture.displays();
    // Read by the test report: one display proves nothing about several.
    println!("DISPLAYS {}", displays.len());
    for d in displays {
        let bounds = b.capture.display_bounds(d.id).unwrap();
        let plan = privacy::plan_capture(&CaptureScope::FullScreen { display: d.id }, bounds, &[]).unwrap();
        let f = b.capture.grab(d.id, &plan).unwrap();
        let (want, got) = (bounds[2] / bounds[3], f.width as f64 / f.height as f64);
        assert!((want - got).abs() < 0.02, "display {}: {want} {got}", d.id);
    }
}

#[test]
fn real_mouse_of_the_user_takes_over() {
    if !enabled() {
        return;
    }
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT, SendInput,
    };
    let monitor = win::monitor::Monitor::start().unwrap();
    let mut a = InputArbiter::new();
    let mut moved = |extra: usize| {
        for i in 0..6 {
            let mv = INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: if i % 2 == 0 { 15 } else { -15 },
                        dy: 0,
                        mouseData: 0,
                        dwFlags: MOUSEEVENTF_MOVE,
                        time: 0,
                        dwExtraInfo: extra,
                    },
                },
            };
            // SAFETY: one initialized mouse record.
            unsafe { SendInput(&[mv], size_of::<INPUT>() as i32) };
            std::thread::sleep(Duration::from_millis(15));
        }
        std::thread::sleep(Duration::from_millis(200));
        let seen = monitor.drain();
        assert!(!seen.is_empty(), "the hooks saw no mouse");
        seen.into_iter().map(|e| a.observe(e, true)).collect::<Vec<_>>()
    };
    let own = moved(freefall_windows::keys::EXTRA_INFO);
    assert!(own.iter().all(|d| *d == Decision::Ignore), "its own mouse: {own:?}");
    let user = moved(0);
    assert!(user.contains(&Decision::Interrupt), "{user:?}");
}

/// Dry run and Guide with the real backends: the app must not notice, and the
/// pointer must not move.
#[test]
fn real_dry_run_and_guide_touch_nothing() {
    if !enabled() {
        return;
    }
    use freefall_client_core::transport::{Transport, mem_pair};
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    win::init().unwrap();
    let fx = fixture();
    let target = bound(&fx);
    let cursor = || {
        let mut p = POINT::default();
        // SAFETY: a plain read.
        unsafe { GetCursorPos(&mut p).unwrap() };
        (p.x, p.y)
    };
    let mut b = win::backends(None, false, Vec::new()).unwrap();
    let bounds = b.capture.display_bounds(1).unwrap();
    let (x, y) = middle(&mut b, target, "button");
    let before = cursor();
    let mut backends = Some(b);
    for mode in [Mode::DryRun, Mode::Guide] {
        let b = backends
            .take()
            .unwrap_or_else(|| win::backends(None, false, Vec::new()).unwrap());
        let (end, mut brain) = mem_pair();
        let mut cfg = ClientConfig::new(CLIENT_NAME);
        cfg.mode = mode;
        let say = |kind: &str, data: serde_json::Value| {
            serde_json::json!({"type": kind, "session": "s_1", "ts": 1.0, "data": data}).to_string()
        };
        brain
            .send_text(say(
                "session.created",
                serde_json::json!({"session": "s_1", "brain": "freefall/0.2"}),
            ))
            .unwrap();
        let mut c = Client::new(cfg, end, b);
        c.start(Duration::from_secs(5)).unwrap();
        assert!(c.capture_once().unwrap());
        // Frame pixels of the button (a frame is at most 1920 wide).
        let s = (bounds[2].min(1920.0)) / bounds[2];
        let (fx_x, fx_y) = (((x - bounds[0]) * s) as i64, ((y - bounds[1]) * s) as i64);
        let wire = serde_json::to_value(mode).unwrap();
        let cmds: Vec<_> = [
            format!("click {fx_x} {fx_y}"),
            "type \"never\"".to_string(),
            "press a".to_string(),
        ]
        .iter()
        .enumerate()
        .map(|(i, l)| serde_json::json!({"cmd_id": format!("c{i}"), "line": l, "frame_seq": 1, "mode": wire}))
        .collect();
        brain
            .send_text(say("computer.commands", serde_json::json!({"cmds": cmds})))
            .unwrap();
        c.pump(Duration::from_secs(5)).unwrap();
        assert_eq!(c.results.len(), 3, "{mode:?}: {:?}", c.results);
    }
    assert!(
        fx.out.recv_timeout(Duration::from_secs(1)).is_err(),
        "the button was pressed"
    );
    assert_eq!(cursor(), before, "the pointer moved");
}

/// The rule "never in a terminal" goes by the program's name. This is the name
/// Windows really gives for a console window.
#[test]
fn real_console_window_is_refused() {
    if !enabled() {
        return;
    }
    use freefall_client_core::floor::{self, Check};
    use std::os::windows::process::CommandExt;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
    const CREATE_NEW_CONSOLE: u32 = 0x10;
    const TITLE: &str = "tiller-console-check";
    win::init().unwrap();
    let child = Command::new("cmd.exe")
        // Busy until it is killed: with /k it would end at once where the
        // test itself has no input to read, as on a build server.
        .args(["/d", "/c", &format!("title {TITLE}& for /l %i in (1,0,2) do @rem")])
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .unwrap();
    let child = Proc(child);
    let mut b = win::backends(None, false, Vec::new()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let (handle, rect) = loop {
        let found = win::probe::windows()
            .into_iter()
            .find(|(h, w)| w.on_screen && win::probe::title(win::probe::hwnd(*h)).contains(TITLE));
        match found {
            Some((h, w)) => break (h, w.rect),
            None if Instant::now() > deadline => panic!("no console window"),
            None => std::thread::sleep(Duration::from_millis(200)),
        }
    };
    std::thread::sleep(Duration::from_millis(500));
    let (x, y) = (rect[0] + rect[2] / 2.0, rect[1] + rect[3] / 2.0);
    let seen = b.ax.seen(Spot::Point(x, y), None).unwrap();
    println!("CONSOLE {:?}", seen.app);
    let rules = freefall_gate::Rules::new(freefall_gate::Platform::Windows);
    for raw in ["click 1 1", "type \"dir\"", "press enter"] {
        let line = freefall_client_core::lines::parse(raw).unwrap();
        let check = floor::check(raw, &line, std::slice::from_ref(&seen), &rules);
        assert!(matches!(check, Check::Refuse(_)), "{raw}: {check:?} for {seen:?}");
    }
    // Windows Terminal keeps its window after the program in it ended, and it
    // would cover what the next test clicks.
    drop(child);
    let there = || win::probe::windows().iter().any(|(h, w)| *h == handle && w.on_screen);
    let deadline = Instant::now() + Duration::from_secs(10);
    while there() {
        assert!(Instant::now() < deadline, "the terminal of this test does not close");
        // SAFETY: asks the window this test opened to close; a stale handle only fails.
        let _ = unsafe { PostMessageW(Some(win::probe::hwnd(handle)), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// The program the app starts: lists apps and displays, and ends when the app
/// is gone (its input closes).
#[test]
fn real_host_program_answers_and_ends_with_the_app() {
    if !enabled() {
        return;
    }
    use std::io::Write;
    let _fx = fixture();
    let mut child = Command::new(env!("CARGO_BIN_EXE_freefall-windows"))
        .arg("--host")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = lines(&mut child);
    let mut stdin = child.stdin.take().unwrap();
    let mut p = Proc(child);
    writeln!(stdin, "{}", serde_json::json!({"op": "apps"})).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let line = out
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .expect("no list of apps");
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        if v["ev"] == "apps" {
            assert!(!v["displays"].as_array().unwrap().is_empty(), "{v}");
            let apps = v["apps"].as_array().unwrap();
            assert!(apps.iter().any(|a| a["name"] == "freefall-fixture.exe"), "{v}");
            break;
        }
    }
    drop(stdin);
    while p.0.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "the host outlived the app");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The model orders a click on "Delete everything" in Drive, and the brain lets
/// it through. Proof that it was prevented comes from the app: it heard nothing.
/// The same click, once the user said yes, does arrive.
#[test]
fn real_delete_is_prevented_without_a_yes_and_done_with_one() {
    if !enabled() {
        return;
    }
    use freefall_client_core::safety::ConfirmPolicy;
    use freefall_client_core::session::Event;
    use freefall_client_core::transport::{Transport, mem_pair};
    use windows::Win32::UI::WindowsAndMessaging::{HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos};
    win::init().unwrap();
    let fx = fixture();
    let target = bound(&fx);
    // Above whatever else is open on this computer. A terminal lay over it on
    // one build server, and the click was refused, rightly.
    let own = win::probe::windows()
        .into_iter()
        .find(|(_, w)| w.owner == target)
        .expect("the fixture's window")
        .0;
    // SAFETY: the window of the fixture this test started.
    unsafe {
        SetWindowPos(
            win::probe::hwnd(own),
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    }
    .unwrap();
    let mut b = win::backends(Some(target), false, Vec::new()).unwrap();
    let bounds = b.capture.display_bounds(1).unwrap();
    let (x, y) = middle_of(&mut b, target, "button", "Delete");
    let (end, mut brain) = mem_pair();
    let mut cfg = ClientConfig::new(CLIENT_NAME);
    cfg.mode = Mode::Drive;
    cfg.drive_consent = true;
    cfg.confirm = ConfirmPolicy::Ask;
    cfg.events = true;
    let say = |kind: &str, data: serde_json::Value| {
        serde_json::json!({"type": kind, "session": "s_1", "ts": 1.0, "data": data}).to_string()
    };
    brain
        .send_text(say(
            "session.created",
            serde_json::json!({"session": "s_1", "brain": "freefall/0.2"}),
        ))
        .unwrap();
    let mut c = Client::new(cfg, end, b);
    c.start(Duration::from_secs(5)).unwrap();
    assert!(c.capture_once().unwrap());
    let s = bounds[2].min(1920.0) / bounds[2];
    let line = format!(
        "click {} {}",
        ((x - bounds[0]) * s) as i64,
        ((y - bounds[1]) * s) as i64
    );
    for (id, yes) in [("c1", false), ("c2", true)] {
        brain
            .send_text(say(
                "computer.commands",
                serde_json::json!({"cmds": [{"cmd_id": id, "line": line, "frame_seq": 1, "mode": "drive"}]}),
            ))
            .unwrap();
        c.pump(Duration::from_secs(5)).unwrap();
        let told: Vec<serde_json::Value> = c
            .take_events()
            .into_iter()
            .filter_map(|e| match e {
                Event::Json(v) => Some(v),
                _ => None,
            })
            .collect();
        let q = told
            .iter()
            .find(|v| v["ev"] == "confirm")
            .unwrap_or_else(|| panic!("{id}: no question for {line:?} in {bounds:?}, but {told:?}"));
        assert!(q["summary"].as_str().unwrap().contains("Delete everything"), "{q}");
        assert!(
            fx.out.recv_timeout(Duration::from_secs(1)).is_err(),
            "the app was touched before the answer"
        );
        c.answer(q["id"].as_str().unwrap(), yes).unwrap();
        let heard = fx.out.recv_timeout(Duration::from_secs(2)).ok();
        assert_eq!(heard.as_deref(), yes.then_some("deleted"));
    }
}
