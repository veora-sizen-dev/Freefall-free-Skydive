import Foundation
@testable import FreefallClient
import FreefallCore
import Testing
@testable import FreefallApp

/// Follow-up to the #435 port: a mode change reconnects Live, and if the
/// brain then fails to start, Live must turn off and close the mic instead of
/// staying on and showing Listening with audio going nowhere.
@MainActor
@Test func liveTurnsOffWhenTheBrainFailsToStartOnReconnect() {
    let state = onboardingState()
    state.autoStartBrain = true
    state.brainURL = "ws://127.0.0.1:8765/v1/session"
    var starts = 0
    state.ensureBrain = { _, done in
        starts += 1
        done(.failed("The brain could not start."))
    }
    state.mode = .background
    state.session = ClientSession(config: SessionConfig())  // an open session, as when Live is on
    state.live = true
    state.consent = Disclosure.Consent(accepted: Set(state.recipients(includeLive: true)))  // Live's company accepted
    state.overlay.model.set(state: .listening)

    state.mode = .guide  // closes the session and reconnects because Live is on

    #expect(starts == 1)
    #expect(state.status == .unreachable("The brain could not start."))
    #expect(!state.live && state.liveDetail == nil)
    #expect(state.overlay.model.state != .listening)
}

/// Without Live the same failure leaves Live off and only reports the brain.
@MainActor
@Test func aFailedBrainStartWithoutLiveChangesNoLiveState() {
    let state = onboardingState()
    state.autoStartBrain = true
    state.brainURL = "ws://127.0.0.1:8765/v1/session"
    state.ensureBrain = { _, done in done(.failed("The brain could not start.")) }
    state.connect()
    #expect(state.status == .unreachable("The brain could not start.") && !state.live)
}

@MainActor
@Test func doubaoLiveIsAnExplicitChoiceForJustTheSeedPlanner() {
    let suite = "ai.freefall.app.doubao-live-choice"
    guard let store = UserDefaults(suiteName: suite) else { return }
    store.removePersistentDomain(forName: suite)
    defer { store.removePersistentDomain(forName: suite) }
    store.set("Doubao", forKey: "provider")
    store.set(BrainLaunch.provider(named: "Doubao").defaultModel, forKey: "model")
    let state = AppState(store: store)
    #expect(!state.doubaoLive && !state.live)
    #expect(state.selectedLiveProvider == LiveProviders.appDefault)
    state.liveProvider = "openai-realtime:gpt-realtime-2.1"
    state.doubaoLive = true
    #expect(!state.live && state.selectedLiveProvider == LiveProviders.doubao)
    #expect(state.keyAccountsForBrain.contains("ARK_API_KEY"))
    #expect(!state.keyAccountsForBrain.contains("GEMINI_API_KEY"))
    let saved = AppState(store: store)
    #expect(!saved.live && saved.usesDoubaoLive)
    saved.live = true
    saved.model = "ep-other"
    #expect(!saved.live && !saved.usesDoubaoLive)
    #expect(saved.selectedLiveProvider == "openai-realtime:gpt-realtime-2.1")
}

@MainActor
private func doubaoLiveState(enabled: Bool = true) -> AppState {
    let state = onboardingState()
    state.provider = "Doubao"
    state.model = BrainLaunch.provider(named: "Doubao").defaultModel
    state.doubaoLive = enabled
    return state
}

@MainActor
@Test func doubaoStopsOnModeChangeAndRespectsLocalSpeech() {
    let state = doubaoLiveState()
    state.mode = .background
    state.session = ClientSession(config: SessionConfig())
    state.live = true
    var starts = 0
    state.ensureBrain = { _, _ in starts += 1 }
    state.mode = .guide
    #expect(!state.live && state.session == nil && starts == 0)
    state.voiceLocal = true
    state.setLive(true)
    #expect(!state.live && !state.wantsLive && starts == 0)
}

/// A saved Doubao choice must respect local speech before requesting consent.
@MainActor
@Test func doubaoLocalSpeechExplainsClipsBeforeAskingForConsent() throws {
    let state = doubaoLiveState()
    var starts = 0
    state.ensureBrain = { _, _ in starts += 1 }
    let section = SpeechRecognitionSection(state: state)
    for (model, local, brain) in [("whisper:small", false, false), ("", true, false),
                                  ("parakeet:v3", true, false), ("", false, true)] {
        state.speechModel = model
        state.voiceLocal = local
        state.brainReportsVoiceLocal = brain
        state.answer = nil
        state.wantsLive = true
        state.setLive(true)
        #expect(!state.live && !state.wantsLive && !state.needsDisclosure && starts == 0)
        #expect(state.overlay.model.state == .error && state.answerIsProblem)
        let reason = try #require(state.answer)
        #expect(reason.contains("voice clip") && reason.contains("Ark") && reason.contains("pause"))
        #expect(!reason.contains("stream"))
        #expect(reason.contains("Cloud") == !model.isEmpty)
        #expect(reason.contains("Voice stays on this Mac") == local)
        #expect(reason.contains("--stt") == brain)
        #expect(reason.count <= 200 && !state.overlay.model.labelText.contains("…"))
        #expect(section.note.contains("voice clip") && !section.note.contains("stream"))
        #expect(!section.note.contains("goes to a cloud service"))
        if brain { #expect(state.overlay.model.labelText.contains("local")) }
        if let chosen = LocalSpeechModel.named(model) {
            #expect(state.overlay.model.labelText.hasPrefix(chosen.name))
        }
    }
}

@MainActor
@Test func doubaoLocalSpeechNoteFollowsTheLiveChoice() {
    let state = doubaoLiveState(enabled: false)
    state.speechModel = "whisper:small"
    state.captureMode = .screen
    let section = SpeechRecognitionSection(state: state)
    let settings = SettingsView(state: state)
    #expect(section.note.contains("stream") && settings.captureNote.contains("streams"))
    state.doubaoLive = true
    #expect(section.note.contains("voice clip") && !section.note.contains("stream"))
    #expect(settings.captureNote.contains("voice clip") && !settings.captureNote.contains("streams"))
    state.captureMode = .app
    #expect(settings.captureNote.contains("Only that app"))
    state.captureMode = .screen
    state.model = "ep-other"
    #expect(section.note.contains("stream") && !section.note.contains("Ark"))
    #expect(settings.captureNote.contains("streams") && !settings.captureNote.contains("Ark"))
}

/// A connected brain can also refuse Live after the app has started the mic.
@MainActor
@Test func doubaoLiveKeepsTheBrainsRefusalAfterClosingTheMic() {
    let state = doubaoLiveState()
    let session = ClientSession(config: SessionConfig(), overlay: state.overlay)
    state.session = session
    state.wire(session)
    state.live = true
    let reason = "Local speech is on. Doubao Live would send a voice clip to Ark after you pause."
    session.handle(Envelope(type: EventType.liveState, ts: 1, data: [
        "on": false, "provider": .string(LiveProviders.doubao), "error": .string(reason)
    ]))
    #expect(!state.live && state.liveDetail == nil)
    #expect(state.overlay.model.state == .error && state.overlay.model.labelText == "Doubao Live is off")
    #expect(state.answerIsProblem && state.answer == reason)

    // A normal stop has no error and leaves the last answer alone.
    state.showAnswer("Previous answer")
    state.live = true
    session.handle(Envelope(type: EventType.liveState, ts: 2, data: [
        "on": false, "provider": .string(LiveProviders.doubao)
    ]))
    #expect(!state.live && state.overlay.model.state == .idle)
    #expect(!state.answerIsProblem && state.answer == "Previous answer")
}
