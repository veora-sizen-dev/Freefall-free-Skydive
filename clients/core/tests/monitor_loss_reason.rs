//! A lost input monitor stops the session, and says so: not "Esc pressed
//! twice", which the user never did.

use freefall_client_core::safety::{
    Decision, EVENT_TAG, InputArbiter, MONITOR_LOST, MONITOR_LOST_TAG, UserEvent, UserEventKind,
};

fn esc(tag: i64, t: f64) -> UserEvent {
    UserEvent {
        kind: UserEventKind::KeyDown { escape: true },
        tag,
        t,
    }
}

/// What the Windows hooks and the Linux monitor post when they stop.
fn lost(t: f64) -> [UserEvent; 2] {
    [esc(MONITOR_LOST_TAG, t), esc(MONITOR_LOST_TAG, t + 0.01)]
}

#[test]
fn a_lost_monitor_stops_everything_with_its_own_reason() {
    for busy in [false, true] {
        let mut a = InputArbiter::new();
        let d: Vec<Decision> = lost(5.0).into_iter().map(|e| a.observe(e, busy)).collect();
        assert_eq!(d, [Decision::KillAll, Decision::KillAll]);
        assert!(a.kill.stopped());
        assert_eq!(a.kill.reason(), Some(MONITOR_LOST));
    }
}

#[test]
fn a_real_esc_twice_keeps_its_reason() {
    let mut a = InputArbiter::new();
    assert_eq!(a.observe(esc(0, 1.0), false), Decision::Ignore);
    assert_eq!(a.observe(esc(0, 1.2), false), Decision::KillAll);
    assert_eq!(a.kill.reason(), Some("Esc pressed twice"));
    // The monitor stopping afterwards does not rewrite why the run stopped.
    for e in lost(2.0) {
        assert_eq!(a.observe(e, false), Decision::KillAll);
    }
    assert_eq!(a.kill.reason(), Some("Esc pressed twice"));
}

#[test]
fn the_agents_own_input_is_still_ignored() {
    let mut a = InputArbiter::new();
    assert_eq!(a.observe(esc(EVENT_TAG, 1.0), true), Decision::Ignore);
    assert_eq!(a.observe(esc(EVENT_TAG, 1.1), true), Decision::Ignore);
    assert!(!a.kill.stopped());
}
