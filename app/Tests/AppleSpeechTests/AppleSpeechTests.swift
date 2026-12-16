import AVFoundation
import Foundation
import Testing
@testable import FreefallAppleSpeech

/// The helper's own logic, offline: arguments, language choice and audio
/// conversion. The recognizer itself is not run here (it needs macOS 26 and a
/// downloaded language).
@Suite struct AppleSpeechTests {
    @Test func parsesTheThreeCommands() {
        #expect(Command.parse(["transcribe", "--locale", "de", "--rate", "24000"])
            == Command(action: .transcribe, locale: "de", rate: 24_000))
        #expect(Command.parse(["status"]) == Command(action: .status))
        #expect(Command.parse(["install", "--locale", "pt-BR"]) == Command(action: .install, locale: "pt-BR"))
    }

    @Test func refusesBadArguments() {
        #expect(Command.parse([]) == nil)
        #expect(Command.parse(["listen"]) == nil)
        #expect(Command.parse(["transcribe", "--locale"]) == nil)
        #expect(Command.parse(["transcribe", "--rate", "fast"]) == nil)
        #expect(Command.parse(["transcribe", "--rate", "100"]) == nil)
        #expect(Command.parse(["transcribe", "--out", "/tmp/x"]) == nil)
    }

    @Test func aBareLanguageTriesTheMacsRegionThenTheUsualOne() {
        let ids = candidates(["de"], region: "DE", preferred: ["en-US", "de-AT"], likelyRegion: { _ in "DE" })
        #expect(ids == ["de-DE", "de-AT", "de"])
        let fr = candidates(["fr"], region: "CH", preferred: [], likelyRegion: { _ in "FR" })
        #expect(fr == ["fr-CH", "fr-FR", "fr"])
    }

    @Test func aFullTagIsKeptAsGiven() {
        #expect(candidates(["pt_BR"], region: "DE") == ["pt-BR"])
        #expect(candidates(["en-US", "de-DE"], region: nil) == ["en-US", "de-DE"])
        #expect(candidates(["", " "], region: "DE").isEmpty)
    }

    @Test func pcmBecomesABufferWithTheSameSamples() throws {
        let samples: [Int16] = [0, 1, -1, 32_767, -32_768]
        var data = Data()
        for s in samples { withUnsafeBytes(of: s.littleEndian) { data.append(contentsOf: $0) } }
        data.append(0x7F)  // an odd trailing byte is dropped
        let buffer = try #require(pcmBuffer(data, rate: 24_000))
        #expect(buffer.format.sampleRate == 24_000 && buffer.format.channelCount == 1)
        #expect(Array(UnsafeBufferPointer(start: buffer.int16ChannelData![0], count: Int(buffer.frameLength))) == samples)
        #expect(pcmBuffer(Data(), rate: 16_000) == nil)
    }

    @Test func convertsToTheRecognizersFormat() throws {
        let second = Data(count: 2 * 24_000)
        let input = try #require(pcmBuffer(second, rate: 24_000))
        let target = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true))
        let out = try #require(convert(input, to: target))
        #expect(out.format == target)
        #expect(abs(Int(out.frameLength) - 16_000) < 200)
    }
}
