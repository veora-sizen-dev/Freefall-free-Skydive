import AVFoundation
import Foundation
#if compiler(>=6.2)
import Speech
#endif

// freefall-apple-speech: speech to text with Apple's on-device recognizer
// (SpeechAnalyzer and SpeechTranscriber, macOS 26 or later). The brain runs it
// for `stt = "apple"` (src/freefall/audio/apple_speech.py). Audio comes in on
// stdin and never leaves the Mac; nothing is written to disk.
//
//   freefall-apple-speech transcribe [--locale TAG] [--rate HZ]   16-bit mono PCM on stdin, text on stdout
//   freefall-apple-speech status [--locale TAG]                    "<locale> installed" or "<locale> missing"
//   freefall-apple-speech install [--locale TAG]                   download the language from Apple, then "<locale> installed"
//
// TAG is a language such as de, pt-BR or en_US; without one the Mac's
// preferred languages are tried in order. The language model is downloaded
// only by `install`: `transcribe` never starts a download.

/// Exit codes the brain maps to its messages (apple_speech.py, EXIT_*).
enum Exit: Int32 {
    case ok = 0
    case failed = 1
    case usage = 2
    case unavailable = 3  // older macOS, or the recognizer is not available on this Mac
    case unsupportedLanguage = 4
    case notInstalled = 5
}

struct HelperError: Error {
    let exit: Exit
    let message: String
}

struct Command: Equatable {
    enum Action: String { case transcribe, status, install }
    var action: Action
    var locale: String = ""
    var rate: Double = 16_000

    /// The arguments after the program name; nil with a usage error.
    static func parse(_ argv: [String]) -> Command? {
        guard let first = argv.first, let action = Action(rawValue: first) else { return nil }
        var cmd = Command(action: action)
        var rest = argv.dropFirst()
        while let flag = rest.popFirst() {
            guard let value = rest.popFirst() else { return nil }
            switch flag {
            case "--locale": cmd.locale = value
            case "--rate":
                guard let rate = Double(value), rate >= 8_000, rate <= 192_000 else { return nil }
                cmd.rate = rate
            default: return nil
            }
        }
        return cmd
    }
}

/// 16-bit little-endian mono PCM as a buffer AVAudioConverter can read. An odd
/// trailing byte is dropped.
func pcmBuffer(_ data: Data, rate: Double) -> AVAudioPCMBuffer? {
    let frames = data.count / 2
    guard frames > 0,
          let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
          let samples = buffer.int16ChannelData?[0]
    else { return nil }
    data.withUnsafeBytes { raw in
        for i in 0..<frames {
            samples[i] = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))
        }
    }
    buffer.frameLength = AVAudioFrameCount(frames)
    return buffer
}

/// The locale identifiers to try, in order. A bare language ("de") is tried
/// with the Mac's region ("de-DE" on a Mac set to Germany), then as one of the
/// user's preferred languages ("en" with "en-GB" in the list), then with the
/// language's usual country ("fr-FR"). The recognizer's own match for a bare
/// language is close to arbitrary ("de" gives "de-CH" on macOS 27.2).
func candidates(
    _ wanted: [String], region: String?, preferred: [String] = [],
    likelyRegion: (String) -> String? = { Locale.Language(identifier: Locale.Language(identifier: $0).maximalIdentifier).region?.identifier }
) -> [String] {
    func clean(_ tag: String) -> String {
        tag.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "_", with: "-")
    }
    var out: [String] = []
    func add(_ id: String) { if !id.isEmpty, !out.contains(id) { out.append(id) } }
    for tag in wanted.map(clean) where !tag.isEmpty {
        guard !tag.contains("-") else {
            add(tag)
            continue
        }
        if let region, !region.isEmpty { add("\(tag)-\(region)") }
        preferred.map(clean).filter { $0.hasPrefix(tag + "-") }.forEach(add)
        if let usual = likelyRegion(tag) { add("\(tag)-\(usual)") }
        add(tag)
    }
    return out
}

/// `buffer` in `format` (the recognizer's), or nil if it cannot be converted.
func convert(_ buffer: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    if buffer.format == format { return buffer }
    guard let converter = AVAudioConverter(from: buffer.format, to: format) else { return nil }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 1024
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
    var fed = false
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, inputStatus in
        if fed {
            inputStatus.pointee = .endOfStream
            return nil
        }
        fed = true
        inputStatus.pointee = .haveData
        return buffer
    }
    return status == .error ? nil : out
}

#if compiler(>=6.2)
@available(macOS 26, *)
enum Recognizer {
    /// The language to use: TAG's closest supported locale, or else the first
    /// of the Mac's preferred languages that the recognizer knows. Never
    /// falls back to another language than the one asked for.
    static func locale(for tag: String) async throws -> Locale {
        guard SpeechTranscriber.isAvailable else {
            throw HelperError(exit: .unavailable, message: "Apple speech recognition is not available on this Mac.")
        }
        let wanted = tag.isEmpty ? Locale.preferredLanguages : [tag]
        let supported = Set(await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) })
        let ids = candidates(wanted, region: Locale.current.region?.identifier, preferred: Locale.preferredLanguages)
        if let exact = ids.first(where: supported.contains) {
            return Locale(identifier: exact)
        }
        for id in ids {
            if let found = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: id)) {
                return found
            }
        }
        let asked = tag.isEmpty ? "the Mac's languages (\(wanted.joined(separator: ", ")))" : tag
        throw HelperError(exit: .unsupportedLanguage, message: "Apple speech does not support \(asked).")
    }

    static func transcriber(_ locale: Locale) -> SpeechTranscriber {
        SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
    }

    /// AssetInventory.status(forModules:) answers "supported" for a language
    /// that is installed but not reserved by this process (macOS 27.2), so
    /// the installed locales are the check, as in Apple's sample code.
    static func installed(_ locale: Locale) async -> Bool {
        let id = locale.identifier(.bcp47)
        return await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == id }
    }

    static func status(_ tag: String) async throws -> String {
        let locale = try await locale(for: tag)
        let state = await installed(locale) ? "installed" : "missing"
        return "\(locale.identifier(.bcp47)) \(state)"
    }

    static func install(_ tag: String) async throws -> String {
        let locale = try await locale(for: tag)
        let module = transcriber(locale)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
            try await request.downloadAndInstall()
        }
        guard await installed(locale) else {
            throw HelperError(exit: .failed, message: "Apple speech for \(locale.identifier(.bcp47)) did not install.")
        }
        return "\(locale.identifier(.bcp47)) installed"
    }

    static func transcribe(_ tag: String, pcm: Data, rate: Double) async throws -> String {
        let locale = try await locale(for: tag)
        guard await installed(locale) else {
            throw HelperError(
                exit: .notInstalled,
                message: "Apple speech for \(locale.identifier(.bcp47)) is not downloaded.")
        }
        let module = transcriber(locale)
        guard let input = pcmBuffer(pcm, rate: rate) else { return "" }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]),
              let buffer = convert(input, to: format)
        else {
            throw HelperError(exit: .failed, message: "Cannot convert the audio for Apple speech.")
        }
        let analyzer = SpeechAnalyzer(modules: [module])
        async let text: String = module.results.reduce(into: "") { acc, result in
            if result.isFinal { acc += String(result.text.characters) }
        }
        let (stream, feed) = AsyncStream<AnalyzerInput>.makeStream()
        feed.yield(AnalyzerInput(buffer: buffer))
        feed.finish()
        if let end = try await analyzer.analyzeSequence(stream) {
            try await analyzer.finalizeAndFinish(through: end)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return try await text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
#endif

func run(_ cmd: Command, stdin: () -> Data) async throws -> String {
    #if compiler(>=6.2)
    if #available(macOS 26, *) {
        switch cmd.action {
        case .status: return try await Recognizer.status(cmd.locale)
        case .install: return try await Recognizer.install(cmd.locale)
        case .transcribe: return try await Recognizer.transcribe(cmd.locale, pcm: stdin(), rate: cmd.rate)
        }
    }
    #endif
    throw HelperError(exit: .unavailable, message: "Apple speech needs macOS 26 or later.")
}

@main
struct AppleSpeech {
    static let usage = "usage: freefall-apple-speech transcribe|status|install [--locale TAG] [--rate HZ]\n"

    static func main() async {
        guard let cmd = Command.parse(Array(CommandLine.arguments.dropFirst())) else {
            FileHandle.standardError.write(Data(usage.utf8))
            exit(Exit.usage.rawValue)
        }
        do {
            let line = try await run(cmd) { FileHandle.standardInput.readDataToEndOfFile() }
            FileHandle.standardOutput.write(Data((line + "\n").utf8))
            exit(Exit.ok.rawValue)
        } catch let error as HelperError {
            FileHandle.standardError.write(Data((error.message + "\n").utf8))
            exit(error.exit.rawValue)
        } catch {
            FileHandle.standardError.write(Data("Apple speech failed: \(error.localizedDescription)\n".utf8))
            exit(Exit.failed.rawValue)
        }
    }
}
