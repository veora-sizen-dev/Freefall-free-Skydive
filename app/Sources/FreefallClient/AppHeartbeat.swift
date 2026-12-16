import CoreMedia
import Foundation
import FreefallCore
import ScreenCaptureKit

/// A static display can stop producing even idle callbacks. One-shot requests
/// only fill that gap. All decisions are made on the serial capture queue.
struct AppHeartbeat {
    struct Request: Hashable {
        let id = UUID()
        let started: Double
    }
    private var current: Request?
    private var outstanding: Set<Request> = []
    private(set) var suspended = false
    private(set) var lastDisplayTime: UInt64 = 0

    mutating func observe(_ status: SCFrameStatus?) {
        if status == .idle { return }
        // A newer frame may itself be held. The sequence alone cannot tell.
        current = nil
        suspended = status != nil && status != .complete && status != .started
    }

    mutating func begin(now: Double, lastSent: Double, interval: Double) -> Request? {
        guard !suspended, interval.isFinite, interval > 0, now - lastSent >= interval + 0.5 else { return nil }
        // ScreenCaptureKit has no cancellation handle. Allow one replacement
        // if a callback is lost, never an unbounded queue of screenshots.
        if let current, now - current.started <= 1 { return nil }
        guard outstanding.count < 2 else { return nil }
        let request = Request(started: now)
        current = request
        outstanding.insert(request)
        return request
    }

    mutating func finish(_ request: Request, now: Double) -> Bool {
        guard outstanding.remove(request) != nil, request == current else { return false }
        current = nil
        return (0...1).contains(now - request.started)
    }

    func accepts(_ status: SCFrameStatus?, time: UInt64?, requested: Bool) -> Bool {
        if suspended || (time.map { $0 < lastDisplayTime } ?? false) { return false }
        return status == nil || status == .complete || (status == .idle && !requested)
    }

    mutating func sent(time: UInt64?) {
        if let time { lastDisplayTime = max(lastDisplayTime, time) }
    }

    static func visible(_ region: DisplayGeometry?, in area: DisplayGeometry, cropped: Bool) -> Bool {
        guard let region else { return false }
        return !cropped || region == area
    }
}

extension ScreenCapturer {
    /// The retry interval lets a frame held for an asynchronous field check
    /// be tried again while the result of that check is still fresh.
    func scheduleHeartbeat(_ filter: SCContentFilter, after delay: Double) {
        queue.asyncAfter(deadline: .now() + delay, execute: DispatchWorkItem { [weak self] in
            guard let self, !self.stopped, let stream = self.stream else { return }
            self.scheduleHeartbeat(filter, after: 0.5)
            self.refreshIfQuiet(stream, filter: filter)
        })
    }

    private func refreshIfQuiet(_ stream: SCStream, filter: SCContentFilter) {
        let now = clock.now()
        guard !heartbeat.suspended, now - lastSent >= options.heartbeat + 0.5,
              let id = bound, boundAlive(id) else { return }
        refreshRegionIfDue()
        let area = display, since = regionSince, previous = seq
        guard stillVisible(id, area: area),
              let request = heartbeat.begin(now: now, lastSent: lastSent, interval: options.heartbeat) else { return }
        let started = mach_absolute_time()
        SCScreenshotManager.captureSampleBuffer(contentFilter: filter, configuration: configuration(for: area)) {
            [weak self, weak stream] sample, error in
            guard let self else { return }
            self.queue.async(execute: DispatchWorkItem {
                guard self.heartbeat.finish(request, now: self.clock.now()), error == nil, let sample,
                      let stream, self.stream === stream, self.seq == previous, self.regionSince == since,
                      self.stillVisible(id, area: area) else { return }
                self.processSample(sample, requestedAt: started)
            })
        }
    }

    private func stillVisible(_ id: ProcessIdentity, area: DisplayGeometry) -> Bool {
        guard !stopped, options.guardsFrames, !regionPending, bound == id,
              display == area, boundAlive(id) else { return false }
        return AppHeartbeat.visible(Self.appRegion(pid: id.pid, in: fullDisplay), in: area, cropped: options.cropToTarget)
    }
}
