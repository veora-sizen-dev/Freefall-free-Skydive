//! One client session with the brain: send frames and element tables, run the
//! brain's commands through the mode gate, answer confirmations and queries.
//!
//! Defaults are the safe ones: dry-run mode (plan, post nothing), full-screen
//! capture unless the user picks Private mode, confirmations denied by a
//! client without UI, Esc twice stops everything.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Value, json};

use freefall_gate::{Platform, Rules};

use crate::backend::{AxAction, Backends, Seen, Spot};
use crate::floor::{self, Check};
use crate::lines::{self, Line};
use crate::media::{self, MediaKind};
use crate::plan::{self, Mapping};
use crate::privacy::{self, CaptureScope, FrameGuard, TargetBinding};
use crate::protocol::*;
use crate::safety::{self, ConfirmPolicy, Decision, InputArbiter, UserEvent};
use crate::transport::{Incoming, Transport};

#[derive(Debug, Clone)]
pub struct ClientConfig {
    /// `client` in session.create, e.g. "freefall-windows/0.2".
    pub client_name: String,
    pub mode: Mode,
    pub scope: CaptureScope,
    pub drive_consent: bool,
    pub confirm: ConfirmPolicy,
    /// `platform` in session.create (macos, windows, linux): the brain plans
    /// ctrl shortcuts on Windows and Linux. From the client name by default.
    pub platform: Option<String>,
    /// Fresh nonce and proof from the app that started the brain.
    pub owner: Option<(String, String)>,
    /// More capabilities, for a client whose UI shows them (draw, live, voice.out).
    pub shows: Vec<String>,
    /// Collect [`Event`]s for a UI (see [`Client::take_events`]).
    pub events: bool,
    /// Do not send a frame equal to the last one, except after a command ran
    /// or every [`HEARTBEAT`].
    pub skip_same: bool,
}

/// What a UI is told, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Json(Value),
    /// The agent's voice (PCM16 mono), Live mode only.
    Voice(Vec<u8>),
}

/// How long the user has to answer the client's own question: below the
/// brain's 30 s limit for one command.
pub const ASK_FOR: Duration = Duration::from_secs(25);
pub const HEARTBEAT: Duration = Duration::from_secs(2);

/// The client's own open question about the command at the front of the queue.
struct Asking {
    id: String,
    cmd_id: String,
    until: Instant,
    seen: Vec<Seen>,
}

enum Gate {
    Go,
    Hold,
    Refuse(String),
}

impl ClientConfig {
    pub fn new(client_name: &str) -> Self {
        ClientConfig {
            client_name: client_name.to_string(),
            mode: Mode::DryRun,
            scope: CaptureScope::FullScreen { display: 1 },
            drive_consent: false,
            confirm: ConfirmPolicy::Deny,
            platform: platform_of(client_name).map(str::to_string),
            owner: None,
            shows: Vec::new(),
            events: false,
            skip_same: false,
        }
    }
}

/// Drains the user's input since the last call (the OS monitor).
pub type UserMonitor = Box<dyn FnMut() -> Vec<UserEvent>>;

const KEEP_FRAMES: usize = 16;
const KEEP_TABLES: usize = 8;

const POINTER_REFUSAL_HINT: &str =
    "Background pointer input refused. Check that the requested point is inside the target window and unobstructed.";
const KEYBOARD_REFUSAL_HINT: &str = "Background keyboard/text input refused. Check that the target window is still open and the intended field is selected.";

struct InputRefusal {
    cmd_id: String,
    hint: &'static str,
}

/// Only attribute refusals when the plan identifies exactly one input family.
fn refusal_hint(events: &[plan::PlannedEvent]) -> Option<&'static str> {
    let (mut pointer, mut keys) = (false, false);
    for e in events {
        match e {
            plan::PlannedEvent::MouseMove { .. }
            | plan::PlannedEvent::MouseDown { .. }
            | plan::PlannedEvent::MouseUp { .. }
            | plan::PlannedEvent::Scroll { .. } => pointer = true,
            plan::PlannedEvent::KeyDown { .. }
            | plan::PlannedEvent::KeyUp { .. }
            | plan::PlannedEvent::Unicode { .. } => keys = true,
            plan::PlannedEvent::Sleep { .. } => {}
        }
    }
    match (pointer, keys) {
        (true, false) => Some(POINTER_REFUSAL_HINT),
        (false, true) => Some(KEYBOARD_REFUSAL_HINT),
        _ => None,
    }
}

pub struct Client<T: Transport> {
    pub cfg: ClientConfig,
    t: T,
    b: Backends,
    started: Instant,
    ids: u64,
    pub session: Option<String>,
    seq: u32,
    frames: VecDeque<(u32, Mapping)>,
    guard: FrameGuard,
    tables: VecDeque<(String, Vec<AxElement>)>,
    last_table: Option<(Vec<AxElement>, [u32; 2])>,
    table_serial: u32,
    arbiter: InputArbiter,
    /// Commands not finished yet, the running one first.
    queue: VecDeque<WireCommand>,
    /// When the `wait` at the front of the queue is over.
    wake: Option<Instant>,
    /// Results not sent yet.
    finished: Vec<CommandResult>,
    stopped: bool,
    rules: Rules,
    asking: Option<Asking>,
    asked: u64,
    /// The brain's open questions: confirm_id to its command and what was there.
    confirms: HashMap<String, (Option<String>, Vec<Seen>, String)>,
    /// Commands the user approved: what they were shown, and the words they read.
    approved: HashMap<String, (Vec<Seen>, String)>,
    /// What the brain last said it is checking: its command and the place it
    /// acts on (keys and text: the focus). No place: it could not be mapped.
    checking: Option<(String, Option<Spot>)>,
    /// Where the agent's last line left the pointer.
    pointer: Option<(f64, f64)>,
    events: Vec<Event>,
    live: Value,
    /// The last frame sent, exactly as sent (the Privacy screen shows it).
    pub last_jpeg: Vec<u8>,
    sent_at: Option<Instant>,
    /// A command ran since the last frame: the brain waits for a new one.
    acted: bool,
    /// The OS user-input monitor (low-level hooks on Windows), polled between
    /// brain messages and before every command, so takeover and Esc twice
    /// fire while a batch runs.
    monitor: Option<UserMonitor>,
    /// Local-only notes (never sent to the brain or a model).
    pub log: Vec<String>,
    pub said: Vec<String>,
    pub labels: Vec<String>,
    pub results: Vec<CommandResult>,
    /// Local Windows diagnostics, kept separate from the session log and wire results.
    refusals: Vec<InputRefusal>,
}

impl<T: Transport> Client<T> {
    pub fn new(cfg: ClientConfig, t: T, b: Backends) -> Self {
        let guard = FrameGuard::new(&cfg.scope);
        let platform = cfg.platform.as_deref().and_then(Platform::parse);
        Client {
            rules: Rules::new(platform.unwrap_or(Platform::host())),
            asking: None,
            asked: 0,
            confirms: HashMap::new(),
            approved: HashMap::new(),
            checking: None,
            pointer: None,
            events: Vec::new(),
            live: Value::Null,
            last_jpeg: Vec::new(),
            sent_at: None,
            acted: false,
            cfg,
            t,
            b,
            started: Instant::now(),
            ids: 0,
            session: None,
            seq: 0,
            frames: VecDeque::new(),
            guard,
            tables: VecDeque::new(),
            last_table: None,
            table_serial: 0,
            arbiter: InputArbiter::new(),
            queue: VecDeque::new(),
            wake: None,
            finished: Vec::new(),
            stopped: false,
            monitor: None,
            log: Vec::new(),
            said: Vec::new(),
            labels: Vec::new(),
            results: Vec::new(),
            refusals: Vec::new(),
        }
    }

    pub fn now(&self) -> f64 {
        self.started.elapsed().as_secs_f64()
    }

    pub fn stopped(&self) -> bool {
        self.stopped
    }

    /// Everything that happened since the last call, for the UI.
    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    fn tell(&mut self, event: Value) {
        if self.cfg.events {
            self.events.push(Event::Json(event));
        }
    }

    /// Any other client event (task actions, live, memory), as given.
    pub fn send_event(&mut self, kind: &str, data: &Value) -> Result<(), String> {
        self.send(kind, data)
    }

    /// One chunk of the user's speech: PCM16 mono, 24 kHz.
    pub fn send_audio(&mut self, pcm: &[u8]) -> Result<(), String> {
        self.seq += 1;
        self.t
            .send_binary(media::encode(MediaKind::AudioIn, self.now(), self.seq, pcm))
    }

    /// The last `live.state` from the brain.
    pub fn last_live(&self) -> &Value {
        &self.live
    }

    /// Commands are waiting or running, or a question is open.
    pub fn busy(&self) -> bool {
        !self.queue.is_empty() || !self.confirms.is_empty()
    }

    fn send(&mut self, kind: &str, data: &impl Serialize) -> Result<(), String> {
        self.ids += 1;
        let text = encode(kind, self.session.as_deref(), self.now(), self.ids, data);
        self.t.send_text(text)
    }

    fn binding(&self) -> Option<TargetBinding> {
        self.cfg.scope.binding()
    }

    /// Send `session.create` and wait for `session.created`.
    pub fn start(&mut self, timeout: Duration) -> Result<SessionCreated, String> {
        let mut modes = vec![Mode::DryRun];
        if self.cfg.mode != Mode::DryRun {
            modes.push(self.cfg.mode);
        }
        let target_app = match &self.cfg.scope {
            CaptureScope::Private { name, .. } => Some(name.clone()),
            CaptureScope::FullScreen { .. } => None,
        };
        let mut capabilities = vec![CAPABILITIES[0].to_string()];
        if target_app.is_some() {
            capabilities.push(CAPABILITIES[1].to_string()); // element tables need a bound target
        }
        capabilities.extend(self.cfg.shows.iter().cloned());
        // The brain uses the first display until the frame metadata arrives.
        let mut displays = self.b.capture.displays();
        if self.cfg.platform.as_deref() == Some("windows")
            && let display = self.cfg.scope.display()
            && let Some(index) = displays.iter().position(|d| d.id == display)
        {
            displays[..=index].rotate_right(1);
        }
        let create = SessionCreate {
            client: self.cfg.client_name.clone(),
            displays,
            modes,
            mode: self.cfg.mode,
            input_backend: if self.cfg.mode.posts_nothing() {
                "dry-run".into()
            } else {
                self.b.input.name().into()
            },
            target_app,
            capabilities,
            drive_consent: (self.cfg.mode == Mode::Drive).then_some(self.cfg.drive_consent),
            platform: self.cfg.platform.clone(),
            owner_nonce: self.cfg.owner.as_ref().map(|o| o.0.clone()),
            owner_proof: self.cfg.owner.as_ref().map(|o| o.1.clone()),
        };
        self.send(ev::SESSION_CREATE, &create)?;
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Some(BrainEvent::SessionCreated(c)) = self.pump(deadline - Instant::now())? {
                return Ok(c);
            }
        }
        Err("no session.created from the brain".into())
    }

    pub fn send_text(&mut self, text: &str) -> Result<(), String> {
        self.send(ev::INPUT_TEXT_APPEND, &json!({ "text": text }))
    }

    /// Capture and send one frame if the scope allows it, then the target's
    /// element table (Private mode). Returns whether a frame was sent.
    pub fn capture_once(&mut self) -> Result<bool, String> {
        if self.stopped || self.guard.tripped().is_some() {
            return Ok(false);
        }
        // Live layout first (#748): bounds, windows and input must agree
        // with the OS right now, not with startup coordinates.
        self.b.capture.refresh();
        let display = self.cfg.scope.display();
        let bounds = self.b.capture.display_bounds(display).ok_or("unknown display")?;
        let windows = self.b.capture.windows();
        let plan = match privacy::plan_capture(&self.cfg.scope, bounds, &windows) {
            Ok(p) => p,
            Err(why) => {
                self.log.push(format!("no frame: {why:?}"));
                return Ok(false);
            }
        };
        // Commands run in this same loop, so every input acknowledged so far
        // was posted before this instant and none during the grab.
        let captured = self.now();
        let frame = self.b.capture.grab(display, &plan)?;
        if !self.guard.allow(frame.owner, self.b.probe.as_ref()) {
            self.log
                .push(format!("capture stopped: {}", self.guard.tripped().unwrap_or("guard")));
            return Ok(false);
        }
        if self.cfg.skip_same
            && !self.acted
            && frame.jpeg == self.last_jpeg
            && self.sent_at.is_some_and(|t| t.elapsed() < HEARTBEAT)
        {
            return Ok(false);
        }
        self.acted = false;
        self.sent_at = Some(Instant::now());
        self.seq += 1;
        let seq = self.seq;
        let size = [frame.width, frame.height];
        self.t
            .send_binary(media::encode(MediaKind::ScreenFrame, self.now(), seq, &frame.jpeg))?;
        let private = plan.keep.is_some();
        let meta = FrameMeta {
            seq,
            width: frame.width,
            height: frame.height,
            display,
            scale: frame.width as f64 / plan.region[2],
            changed_rect: None,
            region: private.then_some(plan.region),
            windows: plan.windows,
            captured: Some(captured),
        };
        self.send(ev::FRAME_META, &meta)?;
        self.tell(json!({
            "ev": "frame", "seq": seq, "width": frame.width, "height": frame.height,
            "bytes": frame.jpeg.len(), "display": display, "private": private, "region": plan.region,
        }));
        self.last_jpeg = frame.jpeg;
        self.frames.push_back((
            seq,
            Mapping {
                region: plan.region,
                frame: size,
            },
        ));
        while self.frames.len() > KEEP_FRAMES {
            self.frames.pop_front();
        }
        if let Some(target) = self.binding() {
            self.send_table(target, seq, plan.region, size)?;
        }
        Ok(true)
    }

    fn send_table(&mut self, target: TargetBinding, seq: u32, region: [f64; 4], size: [u32; 2]) -> Result<(), String> {
        let tree = self.b.ax.tree(target, region, size)?;
        let (elements, truncated) = privacy::element_table(&tree, target, size);
        if self.last_table.as_ref() == Some(&(elements.clone(), size))
            && let Some((table, _)) = self.tables.back()
        {
            let table = table.clone();
            return self.send(
                ev::AX_ELEMENTS,
                &AxElements {
                    table,
                    frame_seq: seq,
                    frame: size,
                    elements: None,
                    truncated: None,
                    unchanged: Some(true),
                },
            );
        }
        self.table_serial += 1;
        let table = format!("t{}", self.table_serial);
        self.tables.push_back((table.clone(), elements.clone()));
        while self.tables.len() > KEEP_TABLES {
            self.tables.pop_front();
        }
        self.last_table = Some((elements.clone(), size));
        self.send(
            ev::AX_ELEMENTS,
            &AxElements {
                table,
                frame_seq: seq,
                frame: size,
                elements: Some(elements),
                truncated: truncated.then_some(true),
                unchanged: None,
            },
        )
    }

    /// Receive and handle at most one message, and carry on after a `wait`
    /// that is over. Returns early when a `wait` ends before `timeout`.
    pub fn pump(&mut self, timeout: Duration) -> Result<Option<BrainEvent>, String> {
        let left = |t: Instant| t.saturating_duration_since(Instant::now());
        let timeout = self.wake.map_or(timeout, |t| timeout.min(left(t)));
        let text = match self.t.recv(timeout)? {
            // Only when nothing has arrived: a stop already sent comes first.
            None => return self.run_queue().map(|_| None),
            Some(Incoming::Binary(b)) => {
                if self.cfg.events
                    && let Ok((MediaKind::VoiceOut, _, _, pcm)) = media::decode(&b)
                {
                    self.events.push(Event::Voice(pcm.to_vec()));
                }
                return Ok(None);
            }
            Some(Incoming::Closed) => return Err("brain closed the session".into()),
            Some(Incoming::Text(t)) => t,
        };
        let event = BrainEvent::parse(&text)?;
        if let Ok(env) = serde_json::from_str::<Value>(&text) {
            self.note_checking(&env);
            if env["type"] == ev::LIVE_STATE {
                self.live = env["data"].clone();
            }
            // Questions are told by `handle`, with what is at the point.
            if env["type"] != ev::CONFIRM_REQUEST {
                self.tell(json!({"ev": "brain", "type": env["type"], "data": env["data"]}));
            }
        }
        self.handle(&event)?;
        Ok(Some(event))
    }

    fn handle(&mut self, event: &BrainEvent) -> Result<(), String> {
        match event {
            BrainEvent::SessionCreated(c) => self.session = Some(c.session.clone()),
            BrainEvent::Label(l) => {
                if matches!(l.label.as_str(), "Paused" | "Listening") {
                    // The task ended. As on macOS, what is left never runs and
                    // nothing stays held; the brain forgets its holds here too.
                    self.queue.clear();
                    self.wake = None;
                    self.forget_questions();
                    self.release_input();
                } else if l.label == "Working" {
                    // The brain got its answer, or waited for it long enough.
                    let over: Vec<String> = self.confirms.drain().map(|(id, _)| id).collect();
                    for id in over {
                        self.tell(json!({"ev": "confirm_closed", "id": id}));
                    }
                }
                self.labels.push(l.label.clone());
            }
            BrainEvent::Say(s) => self.said.push(s.text.clone()),
            BrainEvent::Error(e) => self.log.push(format!("brain error {}: {}", e.code, e.message)),
            BrainEvent::Commands(c) => {
                self.queue.extend(c.cmds.iter().cloned());
                self.run_queue()?;
            }
            // The client's own questions have this name: never let the brain's
            // words stand for one of them.
            BrainEvent::ConfirmRequest(r) if r.confirm_id.starts_with("client-") => {
                return Err("the brain used a name that is kept for the client's own questions".into());
            }
            BrainEvent::ConfirmRequest(r) if self.cfg.confirm == ConfirmPolicy::Ask && !self.stopped => {
                // Show what is there now, not only what the model calls it.
                let seen = match (&self.checking, &r.cmd_id) {
                    (Some((id, Some(spot))), Some(cmd)) if id == cmd => {
                        self.b.ax.seen(*spot, self.cfg.scope.binding()).into_iter().collect()
                    }
                    _ => Vec::new(),
                };
                self.tell(json!({
                    "ev": "confirm", "id": r.confirm_id, "summary": r.summary,
                    "target": seen.first().filter(|s| !s.names.is_empty() || s.app.is_some()).map(floor::describe), "seconds": r.countdown_s, "by": "brain",
                }));
                self.confirms
                    .insert(r.confirm_id.clone(), (r.cmd_id.clone(), seen, r.summary.clone()));
            }
            BrainEvent::ConfirmRequest(r) => {
                let approved = self.cfg.confirm == ConfirmPolicy::Approve && !self.stopped;
                self.log.push(format!("confirm {:?}: {}", approved, r.summary));
                self.send(
                    ev::CONFIRM_REPLY,
                    &ConfirmReply {
                        confirm_id: r.confirm_id.clone(),
                        approved,
                    },
                )?;
            }
            BrainEvent::AxQuery(q) => {
                // Only the bound target's elements; without one, nothing (no other app is read).
                let (elements, frame) = match (self.binding(), self.frames.back().map(|(_, m)| *m)) {
                    (Some(target), Some(m)) => {
                        let tree = self.b.ax.tree(target, m.region, m.frame)?;
                        (privacy::element_table(&tree, target, m.frame).0, Some(m.frame))
                    }
                    _ => (Vec::new(), None),
                };
                let app = match &self.cfg.scope {
                    CaptureScope::Private { name, .. } => Some(name.clone()),
                    CaptureScope::FullScreen { .. } => None,
                };
                self.send(
                    ev::AX_RESULT,
                    &AxResult {
                        query_id: q.query_id.clone(),
                        app,
                        elements,
                        frame,
                    },
                )?;
            }
            BrainEvent::TaskUpdated(_) | BrainEvent::Other(_) => {}
        }
        Ok(())
    }

    /// Run queued commands up to a `wait` that is not over, and send their
    /// results. It never sleeps: frames, queries and stop go on meanwhile.
    fn run_queue(&mut self) -> Result<(), String> {
        while let Some(c) = self.queue.front().cloned() {
            // The user moves first: a takeover or Esc twice since the last
            // command NACKs the rest, which then never run.
            if self.poll_user()? != Decision::Ignore {
                break;
            }
            if let Ok(Line::Wait { ms }) = lines::parse(&c.line)
                && !self.stopped
            {
                let now = Instant::now();
                if now < *self.wake.get_or_insert(now + Duration::from_millis(ms)) {
                    break;
                }
                self.wake = None;
            }
            let result = match self.floor(&c) {
                Gate::Hold => break,
                Gate::Go => self.execute(&c),
                Gate::Refuse(e) => self.failed(&c.cmd_id, e),
            };
            self.approved.remove(&c.cmd_id);
            self.acted = true;
            self.tell(json!({
                "ev": "result", "cmd_id": result.cmd_id, "line": c.line, "ok": result.ok,
                "error": result.error, "observed": result.observed,
            }));
            self.finished.push(result);
            self.queue.pop_front();
        }
        self.send_results()
    }

    fn send_results(&mut self) -> Result<(), String> {
        if self.finished.is_empty() {
            return Ok(());
        }
        let results = std::mem::take(&mut self.finished);
        self.results.extend(results.iter().cloned());
        self.send(ev::COMMAND_RESULTS, &CommandResults { results })
    }

    fn failed(&self, cmd_id: &str, error: String) -> CommandResult {
        CommandResult {
            cmd_id: cmd_id.to_string(),
            ok: false,
            at: self.now(),
            error: Some(error),
            observed: None,
        }
    }

    /// Remember where the brain is about to act, for its question.
    fn note_checking(&mut self, env: &Value) {
        if env["type"] != ev::SAFETY_STARTED {
            return;
        }
        let d = &env["data"];
        let map = d["frame_seq"].as_u64().and_then(|s| self.mapping(s as u32));
        let spot = match (map, d["target"]["x"].as_f64(), d["target"]["y"].as_f64()) {
            _ if d["target"].is_null() => Some(Spot::Focus),
            (Some(m), Some(x), Some(y)) => m.to_global(x as i64, y as i64).ok().map(|(x, y)| Spot::Point(x, y)),
            _ => None,
        };
        self.checking = d["cmd_id"].as_str().map(|id| (id.to_string(), spot));
    }

    fn mapping(&self, seq: u32) -> Option<Mapping> {
        self.frames.iter().find(|(s, _)| *s == seq).map(|(_, m)| *m)
    }

    fn forget_questions(&mut self) {
        let open: Vec<String> = (self.asking.take().map(|a| a.id).into_iter())
            .chain(self.confirms.drain().map(|(id, _)| id))
            .collect();
        for id in open {
            self.tell(json!({"ev": "confirm_closed", "id": id}));
        }
        self.approved.clear();
    }

    /// The client's own check of the command at the front of the queue, when
    /// it would really act (see [`crate::floor`]).
    fn floor(&mut self, c: &WireCommand) -> Gate {
        if self.stopped || self.cfg.mode.posts_nothing() {
            return Gate::Go; // run() posts nothing
        }
        if let Some(a) = self.asking.as_ref().filter(|a| a.cmd_id == c.cmd_id) {
            if Instant::now() < a.until {
                return Gate::Hold;
            }
            let id = a.id.clone();
            self.asking = None;
            self.tell(json!({"ev": "confirm_closed", "id": id}));
            return Gate::Refuse("bad_command: not confirmed in time".into());
        }
        let Ok(line) = lines::parse(&c.line) else {
            return Gate::Go; // run() reports it
        };
        if !line.posts_input() {
            return Gate::Go;
        }
        let lets_go = matches!(line, Line::Release { .. });
        // Nothing moves under a question: a click or key could answer it.
        if !self.confirms.is_empty() && !lets_go {
            return Gate::Hold;
        }
        let holding = || self.b.input.held().iter().any(|k| k.starts_with("mouse"));
        if self.pointer.is_none()
            && match &line {
                Line::Hold { key } => key.starts_with("mouse"),
                Line::Release { key } => key.starts_with("mouse") && holding(),
                _ => false,
            }
        {
            self.release_input();
            return Gate::Refuse("bad_command: the pointer is not where the agent left it; move it first".into());
        }
        let map = c.frame_seq.or(c.seq).and_then(|s| self.mapping(s));
        let Ok(spots) = floor::spots(&line, map.as_ref(), self.pointer) else {
            return Gate::Go; // run() refuses it: no frame, or outside it
        };
        let mut seen = Vec::new();
        let mut unread = None;
        let target = self.binding();
        for s in spots {
            match self.b.ax.seen(s, target) {
                Ok(s) => seen.push(s),
                Err(e) => unread = Some(e),
            }
        }
        if line.is_element()
            && let Some(el) = c.element.as_ref().and_then(|r| {
                let (_, t) = self.tables.iter().find(|(id, _)| *id == r.table)?;
                t.iter().find(|e| e.n == Some(r.n))
            })
        {
            let mut s = Seen {
                names: [&el.title, &el.label, &el.placeholder, &el.id]
                    .into_iter()
                    .flatten()
                    .cloned()
                    .collect(),
                app: match &self.cfg.scope {
                    CaptureScope::Private { name, .. } => Some(name.clone()),
                    CaptureScope::FullScreen { .. } => None,
                },
                ..Default::default()
            };
            // What is really there: its dialog, program and password flag.
            if let Some(target) = target {
                match self.b.ax.seen_element(target, el) {
                    Ok(Some(real)) => {
                        s.names.extend(real.names);
                        s = Seen {
                            names: s.names,
                            app: real.app.or(s.app),
                            ..real
                        };
                    }
                    Ok(None) => {}
                    Err(e) => unread = Some(e),
                }
            }
            seen.push(s);
        }
        let check = match (floor::check(&c.line, &line, &seen, &self.rules), unread) {
            (Check::Pass, Some(e)) => Check::Ask(format!("Could not check what is there ({e})")),
            (check, _) => check,
        };
        // The user said yes to one thing: it must still be there, also when
        // what is there now would not need a question of its own.
        let moved = !line.is_element()
            && !seen.is_empty()
            && (self.approved.get(&c.cmd_id)).is_some_and(|(shown, _)| shown.iter().any(|s| !seen.contains(s)));
        let why = match check {
            Check::Pass if moved && !lets_go => {
                let now = seen.last().map(floor::describe).unwrap_or_default();
                format!("Something else is there since you answered. Now: {now}")
            }
            Check::Pass => return Gate::Go,
            Check::Refuse(e) => {
                if lets_go {
                    self.release_input(); // nothing stays held, and nothing is dropped there
                }
                return Gate::Refuse(e);
            }
            Check::Ask(why) => why,
        };
        // The user already said yes to this command, and what they were shown
        // is still there. A numbered control or a link: the question they
        // read named that very one. No words: they answered the client's own.
        let named = |summary: &str| {
            if let Line::Open { target } = &line {
                return summary.contains(target.as_str());
            }
            matches!(line, Line::PressElement { .. })
                && seen
                    .last()
                    .and_then(|s| s.names.iter().find(|n| !n.trim().is_empty()))
                    .is_some_and(|n| summary.contains(&format!("\"{n}\"")))
        };
        if self
            .approved
            .get(&c.cmd_id)
            .is_some_and(|(ok, summary)| (*ok == seen && (summary.is_empty() || !ok.is_empty())) || named(summary))
        {
            return Gate::Go;
        }
        match self.cfg.confirm {
            ConfirmPolicy::Approve => Gate::Go,
            ConfirmPolicy::Deny => Gate::Refuse(format!("bad_command: needs the user's confirmation: {why}")),
            ConfirmPolicy::Ask => {
                self.asked += 1;
                let id = format!("client-{}", self.asked);
                self.tell(json!({
                    "ev": "confirm", "id": id, "summary": why, "line": c.line,
                    "target": seen.last().map(floor::describe),
                    "seconds": ASK_FOR.as_secs(), "by": "client",
                }));
                self.asking = Some(Asking {
                    id,
                    cmd_id: c.cmd_id.clone(),
                    until: Instant::now() + ASK_FOR,
                    seen,
                });
                Gate::Hold
            }
        }
    }

    /// The user's reply to a question (`confirm` event). Returns whether it
    /// was still open: a late or unknown id changes nothing.
    pub fn answer(&mut self, id: &str, approved: bool) -> Result<bool, String> {
        // The click on the button is not a takeover: read it while still asking.
        if self.poll_user()? != Decision::Ignore {
            return Ok(false);
        }
        if self.asking.as_ref().is_some_and(|a| a.id == id) {
            let a = self.asking.take().expect("checked");
            if approved && Instant::now() < a.until {
                self.approved.insert(a.cmd_id, (a.seen, String::new()));
            } else {
                let r = self.failed(&a.cmd_id, "bad_command: the user declined this action".into());
                self.tell(json!({"ev": "result", "cmd_id": r.cmd_id, "ok": false, "error": r.error}));
                self.finished.push(r);
                self.queue.pop_front();
            }
            self.tell(json!({"ev": "confirm_closed", "id": id, "approved": approved}));
            self.run_queue()?;
            return Ok(true);
        }
        let Some((cmd_id, seen, summary)) = self.confirms.remove(id) else {
            return Ok(false);
        };
        if let (true, Some(cmd)) = (approved, cmd_id) {
            self.approved.insert(cmd, (seen, summary));
        }
        self.tell(json!({"ev": "confirm_closed", "id": id, "approved": approved}));
        self.send(
            ev::CONFIRM_REPLY,
            &ConfirmReply {
                confirm_id: id.to_string(),
                approved,
            },
        )?;
        self.run_queue()?; // what waited behind the question
        Ok(true)
    }

    fn execute(&mut self, c: &WireCommand) -> CommandResult {
        let outcome = self.run(c);
        let at = self.now();
        match outcome {
            Ok(observed) => CommandResult {
                cmd_id: c.cmd_id.clone(),
                ok: true,
                at,
                error: None,
                observed: Some(observed),
            },
            Err(error) => CommandResult {
                cmd_id: c.cmd_id.clone(),
                ok: false,
                at,
                error: Some(error),
                observed: None,
            },
        }
    }

    fn run(&mut self, c: &WireCommand) -> Result<Value, String> {
        if self.stopped {
            return Err("bad_command: stopped by the user".into());
        }
        let line = lines::parse(&c.line).map_err(|e| format!("bad_command: {e}"))?;
        if let Line::NoInput { verb } = &line
            && lines::is_draw(verb)
        {
            return self.draw(c);
        }
        if !line.posts_input() {
            return Ok(json!({ "via": "noop" }));
        }
        let target = self.binding();
        safety::check_mode(self.cfg.mode, c.mode, self.cfg.drive_consent, target.is_some())?;
        if line.is_element() {
            return self.run_element(c, &line);
        }
        if matches!(&line, Line::Release { key } if key == "all") {
            if self.cfg.mode == Mode::DryRun {
                return Ok(json!({ "via": "dry-run", "planned": ["release all"] }));
            }
            // The brain's own `release all` ends a drag where the pointer is.
            let released = self.release(false);
            return Ok(json!({ "via": "hid-events", "released": released }));
        }
        if let Line::Open { target } = &line {
            return self.open(target);
        }
        let seq = c.frame_seq.or(c.seq).ok_or("no_frame_mapping")?;
        let mapping = self
            .frames
            .iter()
            .find(|(s, _)| *s == seq)
            .map(|(_, m)| *m)
            .ok_or("no_frame_mapping")?;
        let events = plan::plan(&line, &mapping)?;
        if self.cfg.mode == Mode::DryRun {
            let planned: Vec<String> = events.iter().map(ToString::to_string).collect();
            return Ok(json!({ "via": "dry-run", "planned": planned }));
        }
        match self.b.input.post(&events, self.cfg.mode, target) {
            Ok(via) => {
                for e in &events {
                    if let plan::PlannedEvent::MouseMove { x, y } = e {
                        self.pointer = Some((*x, *y));
                    }
                }
                floor::note_ran(&c.line, &line, &mut self.rules);
                Ok(json!({ "via": via }))
            }
            Err(e) => {
                // Part of the events may have gone out: let go of anything
                // the agent still holds before reporting the failure.
                let released = self.release_input();
                if !released.is_empty() {
                    self.log.push(format!("released after a failed post: {released:?}"));
                }
                if self.cfg.platform.as_deref() == Some("windows")
                    && self.cfg.mode == Mode::Background
                    && e == "off_target_window"
                    && let Some(hint) = refusal_hint(&events)
                {
                    self.refusals.push(InputRefusal {
                        cmd_id: c.cmd_id.clone(),
                        hint,
                    });
                }
                Err(e)
            }
        }
    }

    /// A drawing for the overlay: the parsed line and the frame it was made
    /// for. Never over a password field.
    fn draw(&mut self, c: &WireCommand) -> Result<Value, String> {
        if !self.cfg.shows.iter().any(|s| s == "draw") {
            return Ok(json!({ "via": "noop" }));
        }
        let map = c
            .frame_seq
            .or(c.seq)
            .and_then(|s| self.mapping(s))
            .ok_or("no_frame_mapping")?;
        let table = c
            .element
            .as_ref()
            .and_then(|r| self.tables.iter().find(|(id, _)| *id == r.table));
        let elements = table.map(|(id, t)| freefall_lines::Elements {
            table: json!(id),
            items: t
                .iter()
                .filter_map(|e| Some((e.n? as i64, serde_json::to_value(e).ok()?)))
                .collect(),
        });
        let [w, h] = map.frame.map(i64::from);
        let pc = self.rules.platform != Platform::Macos;
        let cmd = match freefall_lines::parse_line(&c.line, Some(w), Some(h), 0, elements.as_ref(), pc) {
            Some(freefall_lines::Parsed::Command(cmd)) => cmd,
            Some(freefall_lines::Parsed::Rejected(r)) => return Err(format!("bad_command: {}", r.reason)),
            None => return Err("bad_command: not a drawing".into()),
        };
        let rect = c.element.as_ref().and_then(|r| {
            let e = table?.1.iter().find(|e| e.n == Some(r.n))?;
            Some([e.x, e.y, e.w, e.h])
        });
        if rect.is_none()
            && let (Some(x), Some(y)) = (cmd.args.get("x"), cmd.args.get("y"))
            && let (Some(x), Some(y)) = (x.as_f64(), y.as_f64())
            && let Ok((x, y)) = map.to_global(x as i64, y as i64)
            && self
                .b
                .ax
                .seen(Spot::Point(x, y), self.binding())
                .is_ok_and(|s| s.password)
        {
            return Err("draw_secure_field".into());
        }
        self.tell(json!({
            "ev": "draw", "verb": cmd.verb, "args": cmd.args, "rect": rect,
            "region": map.region, "frame": map.frame,
        }));
        Ok(json!({ "via": "overlay" }))
    }

    /// Let go of every key and button the agent holds (drive mode), as a stop
    /// does: a held mouse button goes back to where it went down first.
    /// Returns the names released; a failure is logged, never fatal.
    pub fn release_input(&mut self) -> Vec<String> {
        self.release(true)
    }

    fn release(&mut self, back: bool) -> Vec<String> {
        if self.cfg.mode.posts_nothing() {
            return Vec::new();
        }
        self.rules.held.clear();
        let res = if back {
            self.b.input.let_go()
        } else {
            self.b.input.release_all()
        };
        match res {
            Ok(names) => names,
            Err(e) => {
                self.log.push(format!("release failed: {e}"));
                Vec::new()
            }
        }
    }

    /// The OS user-input monitor, polled between brain messages and before
    /// every command.
    pub fn set_user_monitor(&mut self, monitor: UserMonitor) {
        self.monitor = Some(monitor);
    }

    /// Feed everything the user did since the last poll to the session.
    /// Returns the strongest decision (KillAll over Interrupt over Ignore).
    pub fn poll_user(&mut self) -> Result<Decision, String> {
        let events = match self.monitor.as_mut() {
            Some(m) => m(),
            None => return Ok(Decision::Ignore),
        };
        let mut strongest = Decision::Ignore;
        for e in events {
            match self.on_user_event(e)? {
                Decision::KillAll => strongest = Decision::KillAll,
                Decision::Interrupt if strongest == Decision::Ignore => strongest = Decision::Interrupt,
                _ => {}
            }
        }
        Ok(strongest)
    }

    /// `open "name"`: no input events. A session with a target app opens only
    /// that app (`Notepad` is `notepad.exe`). Dry-run plans it; only Drive
    /// mode runs it, through the backend's own list of apps and folders.
    fn open(&mut self, name: &str) -> Result<Value, String> {
        let app = |s: &str| s.trim().to_lowercase().trim_end_matches(".exe").to_string();
        if let CaptureScope::Private { name: target, .. } = &self.cfg.scope
            && app(name) != app(target)
        {
            return Err("off_target_app".into());
        }
        if self.cfg.mode == Mode::DryRun {
            return Ok(json!({ "via": "dry-run", "planned": ["open"] }));
        }
        if self.cfg.mode != Mode::Drive {
            return Err("bad_command: opening an app would take the screen; that needs Drive mode".into());
        }
        Ok(json!({ "via": self.b.input.open(name)? }))
    }

    fn run_element(&mut self, c: &WireCommand, line: &Line) -> Result<Value, String> {
        let target = self.binding().ok_or("no_target_app")?;
        let r = c.element.as_ref().ok_or("bad_command: element line without a table")?;
        let n = match line {
            Line::PressElement { n } | Line::TypeElement { n, .. } | Line::FocusElement { n } => *n,
            _ => unreachable!(),
        };
        if n != r.n {
            return Err("bad_command: element id differs from the table reference".into());
        }
        let (_, table) = self.tables.iter().find(|(t, _)| *t == r.table).ok_or("stale_target")?;
        let el = table.iter().find(|e| e.n == Some(n)).cloned().ok_or("stale_target")?;
        // Re-read: the element must still be there with the same role, name and frame.
        let m = self.frames.back().map(|(_, m)| *m).ok_or("no_frame_mapping")?;
        let tree = self.b.ax.tree(target, m.region, m.frame)?;
        let (now, _) = privacy::element_table(&tree, target, m.frame);
        let same = |e: &AxElement| {
            e.role == el.role
                && (
                    e.title.as_ref(),
                    e.label.as_ref(),
                    e.placeholder.as_ref(),
                    e.id.as_ref(),
                ) == (
                    el.title.as_ref(),
                    el.label.as_ref(),
                    el.placeholder.as_ref(),
                    el.id.as_ref(),
                )
                && (e.x - el.x).abs() <= 1
                && (e.y - el.y).abs() <= 1
                && (e.w - el.w).abs() <= 1
                && (e.h - el.h).abs() <= 1
        };
        let current = now.into_iter().find(same).ok_or("stale_target")?;
        let action = match line {
            Line::PressElement { .. } => AxAction::Press,
            Line::FocusElement { .. } => AxAction::Focus,
            Line::TypeElement { text, .. } => AxAction::Insert(text.clone()),
            _ => unreachable!(),
        };
        if current.enabled == Some(false) && action != AxAction::Focus {
            return Err("element_disabled".into());
        }
        // Background mode must not steal foreground focus (#747): a Focus
        // action (or Press on a text field, which focuses) is refused
        // recoverably so the planner can use coordinates or ask for Drive.
        // Dry-run above already planned it without posting anything.
        if self.cfg.mode == Mode::Background
            && (matches!(action, AxAction::Focus)
                || (matches!(action, AxAction::Press)
                    && matches!(current.role.as_str(), "field" | "combobox" | "document")))
        {
            return Err(
                "background_focus: focusing would steal the foreground in Background mode; use coordinates or Drive mode"
                    .into(),
            );
        }
        let read_back = json!({ "role": current.role, "title": current.title, "label": current.label });
        if self.cfg.mode == Mode::DryRun {
            let verb = match action {
                AxAction::Press => "press",
                AxAction::Focus => "focus",
                AxAction::Insert(_) => "insert",
            };
            return Ok(json!({ "via": "dry-run", "planned": [format!("ax {verb} #{n}")], "element": read_back }));
        }
        let via = self.b.ax.act(target, &current, &action)?;
        Ok(json!({ "via": via, "element": read_back }))
    }

    /// Feed one user input event from the OS monitor. Esc twice stops the
    /// session for good; other user input NACKs what is in flight.
    ///
    /// Takeover follows the macOS client: it applies while commands are in
    /// flight or the agent holds a key or button, and not in background or
    /// guide mode (the user keeps working elsewhere there). Esc twice applies
    /// in every mode. Both let go of whatever the agent holds.
    pub fn on_user_event(&mut self, e: UserEvent) -> Result<Decision, String> {
        let interrupts = !matches!(self.cfg.mode, Mode::Background | Mode::Guide);
        if e.tag != safety::EVENT_TAG
            && matches!(
                e.kind,
                safety::UserEventKind::MouseMove | safety::UserEventKind::MouseDown | safety::UserEventKind::MouseUp
            )
        {
            self.pointer = None;
        }
        // While a question is open the user is answering it, and nothing runs.
        let asking = self.asking.is_some() || !self.confirms.is_empty();
        let busy = interrupts && !asking && (!self.queue.is_empty() || !self.b.input.held().is_empty());
        let d = self.arbiter.observe(e, busy);
        match d {
            Decision::Ignore => {}
            Decision::Interrupt => self.interrupt(NackScope::UserInput)?,
            Decision::KillAll => self.stop_all()?,
        }
        Ok(d)
    }

    /// Stop everything for good, as Esc twice does: nothing more runs in
    /// this session, what is held is let go, questions close unanswered.
    pub fn stop_all(&mut self) -> Result<(), String> {
        self.stopped = true;
        self.interrupt(NackScope::Escape)
    }

    fn interrupt(&mut self, scope: NackScope) -> Result<(), String> {
        self.forget_questions();
        self.pointer = None;
        let released = self.release_input();
        self.wake = None;
        let cmd_ids: Vec<String> = self.queue.drain(..).map(|c| c.cmd_id).collect();
        let at = self.now();
        self.finished.extend(cmd_ids.iter().map(|id| CommandResult {
            cmd_id: id.clone(),
            ok: false,
            at,
            error: Some("bad_command: interrupted by the user".into()),
            observed: None,
        }));
        self.tell(json!({
            "ev": "interrupted", "by": if scope == NackScope::Escape { "stop" } else { "user" },
            "released": released, "dropped": cmd_ids.len(),
        }));
        let nack = InputNack {
            scope,
            cmd_ids,
            released,
        };
        self.send(ev::INPUT_NACK, &nack)?;
        self.send_results()
    }

    /// `client.state` with the pointer and held keys. `frontmost` is the
    /// frontmost app instance; only the target's name is ever sent.
    pub fn send_state(
        &mut self,
        held: Vec<String>,
        pointer: Point,
        frontmost: Option<TargetBinding>,
    ) -> Result<(), String> {
        let state = ClientState {
            held,
            frontmost_app: privacy::frontmost_for_wire(frontmost, &self.cfg.scope),
            pointer,
            drive_consent: (self.cfg.mode == Mode::Drive).then_some(self.cfg.drive_consent),
        };
        self.send(ev::CLIENT_STATE, &state)
    }

    /// The CLI prints these once at exit, after releasing input.
    pub fn refusal_hints(&self) -> impl Iterator<Item = String> + '_ {
        self.refusals.iter().map(|r| format!("{}: {}", r.cmd_id, r.hint))
    }
}

/// Exit, an error or a panic: never leave a key or button down.
impl<T: Transport> Drop for Client<T> {
    fn drop(&mut self) {
        let _ = self.release_input();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_hint_needs_one_unambiguous_input_family() {
        use crate::lines::parse;
        use crate::plan::plan;
        let m = Mapping {
            region: [0.0, 0.0, 10.0, 10.0],
            frame: [10, 10],
        };
        let planned = |l: &str| plan(&parse(l).unwrap(), &m).unwrap();
        assert_eq!(refusal_hint(&planned("click 1 1")), Some(POINTER_REFUSAL_HINT));
        assert_eq!(refusal_hint(&planned(r#"type "x""#)), Some(KEYBOARD_REFUSAL_HINT));
        assert_eq!(refusal_hint(&planned("press a")), Some(KEYBOARD_REFUSAL_HINT));
        assert_eq!(refusal_hint(&planned("wait 10")), None, "sleeps only");
        assert_eq!(refusal_hint(&[]), None, "nothing to post");
        let mixed = [planned("click 1 1"), planned("press a")].concat();
        assert_eq!(refusal_hint(&mixed), None, "both families: no guess");
    }
}
