import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import Testing
@testable import FreefallClient
import FreefallCore

/// No screen stream, microphone, Accessibility calls or system prompts.
@Suite struct AppHeartbeatTests {
    private func request(_ h: inout AppHeartbeat, at now: Double, lastSent: Double) throws -> AppHeartbeat.Request {
        let ticket = h.begin(now: now, lastSent: lastSent, interval: 1)
        return try #require(ticket)
    }

    @Test func allowsAReplacementAfterTimeoutAndIgnoresTheOldCallback() throws {
        var h = AppHeartbeat()
        #expect(h.begin(now: 1.25, lastSent: 0, interval: 1) == nil)
        let first = try request(&h, at: 1.5, lastSent: 0)
        #expect(h.begin(now: 2, lastSent: 0, interval: 1) == nil)
        let newer = try request(&h, at: 2.6, lastSent: 0)
        #expect(h.finish(first, now: 2.7) == false)
        #expect(h.finish(newer, now: 2.8) == true)
        #expect(h.finish(newer, now: 2.9) == false)
        #expect(h.begin(now: 3, lastSent: 2.8, interval: 1) == nil)
        #expect(h.begin(now: 50, lastSent: 5, interval: 0) == nil)
    }

    @Test func boundsLostRequestsAndRejectsSlowSamples() throws {
        var h = AppHeartbeat()
        let first = try request(&h, at: 2, lastSent: -1)
        let second = try request(&h, at: 4, lastSent: -1)
        #expect(h.begin(now: 6, lastSent: -1, interval: 1) == nil)
        #expect(h.finish(second, now: 6) == false)
        let third = try request(&h, at: 7, lastSent: -1)
        #expect(h.finish(first, now: 7.1) == false)
        #expect(h.finish(third, now: 7.2) == true)
    }

    @Test func supersededEvenIfTheStreamFrameWasHeld() throws {
        var h = AppHeartbeat()
        let r = try request(&h, at: 2, lastSent: 0)
        h.observe(.complete)
        #expect(h.finish(r, now: 2.2) == false)
        let retry = try request(&h, at: 2.5, lastSent: -1)
        h.observe(.idle)
        #expect(h.finish(retry, now: 2.6) == true)
    }

    @Test func aSuspendedStreamCannotBeRevivedByAnIdleBuffer() throws {
        for state in [SCFrameStatus.blank, .suspended, .stopped] {
            var h = AppHeartbeat()
            let r = try request(&h, at: 2, lastSent: 0)
            h.observe(state)
            #expect(h.finish(r, now: 2.1) == false)
            h.observe(.idle)
            #expect(!h.accepts(.idle, time: 99, requested: false))
            #expect(h.begin(now: 10, lastSent: 0, interval: 1) == nil)
            h.observe(.complete)
            #expect(h.begin(now: 12, lastSent: 10, interval: 1) != nil)
        }
    }

    @Test func comparesTimeAcrossBothSourcesWhenAvailable() {
        var h = AppHeartbeat()
        h.sent(time: 100)
        #expect(!h.accepts(.complete, time: 99, requested: false))
        #expect(!h.accepts(.complete, time: 99, requested: true))
        #expect(h.accepts(.complete, time: 111, requested: true))
        #expect(h.accepts(nil, time: nil, requested: true))
        #expect(!h.accepts(.idle, time: nil, requested: true))
        #expect(!h.accepts(.blank, time: nil, requested: true))
    }

    @Test func requiresVisibleWindowsAndTheSameCrop() {
        let area = DisplayGeometry(id: 2, x: -320, y: 80, widthPt: 160, heightPt: 120, scale: 1)
        var moved = area
        moved.x += 5
        var retina = area
        retina.scale = 2
        #expect(!AppHeartbeat.visible(nil, in: area, cropped: true))
        #expect(!AppHeartbeat.visible(nil, in: area, cropped: false))
        #expect(!AppHeartbeat.visible(moved, in: area, cropped: true))
        #expect(!AppHeartbeat.visible(retina, in: area, cropped: true))
        #expect(AppHeartbeat.visible(area, in: area, cropped: true))
        #expect(AppHeartbeat.visible(moved, in: area, cropped: false))
    }

    static func picture(_ brightness: UInt8) throws -> CMSampleBuffer {
        var storage: CVPixelBuffer?
        let result = CVPixelBufferCreate(nil, 160, 120, kCVPixelFormatType_32BGRA, nil, &storage)
        try #require(result == kCVReturnSuccess)
        let buffer = try #require(storage)
        CVPixelBufferLockBaseAddress(buffer, [])
        memset(CVPixelBufferGetBaseAddress(buffer), Int32(brightness), CVPixelBufferGetBytesPerRow(buffer) * 120)
        CVPixelBufferUnlockBaseAddress(buffer, [])
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: buffer, formatDescriptionOut: &format)
        let description = try #require(format)
        var sample: CMSampleBuffer?
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
        CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: buffer, formatDescription: description,
                                                sampleTiming: &timing, sampleBufferOut: &sample)
        return try #require(sample)
    }

    @Test func checksGeometryAndOnlyCommitsADeliveredPicture() throws {
        var frames: [CapturedFrame] = []
        let capture = ScreenCapturer(options: CaptureOptions(), clock: SessionClock()) { frames.append($0) }
        let area = DisplayGeometry(id: 2, x: -240, y: 40, widthPt: 80, heightPt: 60, scale: 2)
        capture.display = area
        capture.fullDisplay = area
        capture.secureFields = { _ in .mask([]) }
        let a = try Self.picture(255), b = try Self.picture(64)
        capture.regionPending = true
        capture.processSample(a, requestedAt: 100)
        capture.regionPending = false
        capture.display.scale = 1
        capture.processSample(a, requestedAt: 100)
        #expect(frames.isEmpty)
        capture.display = area
        capture.processSample(a, requestedAt: nil)
        #expect(frames.count == 1)
        capture.secureFields = { _ in .hold(.webFieldUnknown) }
        capture.processSample(b, requestedAt: 200)
        #expect(frames.count == 1)
        capture.secureFields = { _ in .mask([]) }
        capture.processSample(b, requestedAt: 200)
        #expect(frames.map(\.seq) == [1, 2])
        #expect(capture.heartbeat.lastDisplayTime == 200)
        #expect(frames.last?.changedRect?.isEmpty == false)
        capture.stop()
        capture.processSample(a, requestedAt: 100)
        #expect(frames.count == 2)
    }
}
