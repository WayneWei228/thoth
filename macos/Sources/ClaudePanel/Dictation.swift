import AVFoundation
import AppKit

enum DictationText {
    static func join(_ draft: String, _ spoken: String) -> String {
        let prefix = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let suffix = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
        if prefix.isEmpty { return suffix }
        if suffix.isEmpty { return prefix }
        if let last = prefix.unicodeScalars.last, let first = suffix.unicodeScalars.first,
           unspaced(last) || unspaced(first) || ".,!?;:…".unicodeScalars.contains(first) {
            return prefix + suffix
        }
        return prefix + " " + suffix
    }

    private static func unspaced(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3000...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0xFF00...0xFFEF: true
        default: false
        }
    }
}

final class SpeechSettings {
    static let shared = SpeechSettings()
    static let changed = Notification.Name("ThothSpeechServerChanged")
    private(set) var server: SpeechServer?

    func refresh() {
        Backend.shared.get("api/speech", as: SpeechServer.self, timeout: 5) { [weak self] answer in
            guard let self, let answer else { return }
            self.take(answer)
        }
    }

    func take(_ answer: SpeechServer) {
        let next = answer.isSet ? answer : nil
        guard next != server else { return }
        server = next
        NotificationCenter.default.post(name: SpeechSettings.changed, object: nil)
    }
}

protocol DictationSource: AnyObject {
    func start(_ onPCM: @escaping (Data) -> Void) throws
    func stop()
}

final class PCM16Converter: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let output: AVAudioFormat

    init?(from input: AVAudioFormat) {
        guard let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(SpeechUpload.sampleRate), channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: input, to: output) else { return nil }
        self.converter = converter
        self.output = output
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        let ratio = output.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 16
        guard let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
        var fed = false
        var failure: NSError?
        let status = converter.convert(to: converted, error: &failure) { _, state in
            if fed {
                state.pointee = .noDataNow
                return nil
            }
            fed = true
            state.pointee = .haveData
            return buffer
        }
        guard status != .error, converted.frameLength > 0, let samples = converted.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(converted.frameLength) * 2)
    }
}

final class MicrophoneSource: DictationSource {
    private let engine = AVAudioEngine()
    private var tapped = false

    func start(_ onPCM: @escaping (Data) -> Void) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let converter = PCM16Converter(from: format) else {
            throw SpeechError.failed("This Mac has no microphone that Thoth can use")
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            guard let pcm = converter.convert(buffer) else { return }
            DispatchQueue.main.async { onPCM(pcm) }
        }
        tapped = true
        engine.prepare()
        do { try engine.start() } catch {
            stop()
            throw error
        }
    }

    func stop() {
        if engine.isRunning { engine.stop() }
        guard tapped else { return }
        tapped = false
        engine.inputNode.removeTap(onBus: 0)
    }
}

final class RecordedSource: DictationSource {
    static let chunk = SpeechUpload.sampleRate * 2 / 10
    private let pcm: Data
    private var timer: Timer?
    private var offset = 0

    init(pcm: Data) { self.pcm = pcm }

    convenience init?(wav url: URL) {
        guard let pcm = RecordedSource.pcm(inWav: (try? Data(contentsOf: url)) ?? Data()) else { return nil }
        self.init(pcm: pcm)
    }

    static func pcm(inWav wav: Data) -> Data? {
        guard wav.count > 44, wav.prefix(4).elementsEqual(Data("RIFF".utf8)), let marker = wav.range(of: Data("data".utf8)),
              marker.upperBound + 4 <= wav.count else { return nil }
        return wav.subdata(in: (marker.upperBound + 4)..<wav.count)
    }

    func next() -> Data? {
        guard offset < pcm.count else { return nil }
        let end = min(offset + RecordedSource.chunk, pcm.count)
        defer { offset = end }
        return pcm.subdata(in: offset..<end)
    }

    func start(_ onPCM: @escaping (Data) -> Void) throws {
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            guard let self, let piece = self.next() else { return }
            onPCM(piece)
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }
}

@MainActor
final class MacDictation {
    enum Phase: Equatable { case idle, recording, finishing }
    static let noAnswer = "The speech server did not answer. The text is kept as it was."
    static let noMicrophone = "Thoth may not use the microphone. Allow it in System Settings → Privacy & Security → Microphone."

    private(set) var phase = Phase.idle {
        didSet { if phase != oldValue { onPhase?(phase) } }
    }
    var onPhase: ((Phase) -> Void)?
    var onText: ((String) -> Void)?
    var onProblem: ((String) -> Void)?
    private var cloud: CloudDictation?
    private var source: DictationSource?
    private var attempt = 0
    private let makeLink: @MainActor (SpeechServer) -> RealtimeLink
    private let upload: (Data, SpeechServer) async throws -> String
    private let cleanup: (String, SpeechServer) async throws -> String
    private let allowed: (DictationSource) async -> Bool

    init(makeLink: @escaping @MainActor (SpeechServer) -> RealtimeLink = { RealtimeSocket(server: $0) },
         upload: @escaping (Data, SpeechServer) async throws -> String = { try await SpeechUpload.transcribe(pcm16: $0, server: $1) },
         cleanup: @escaping (String, SpeechServer) async throws -> String = { try await SpeechCleanup.tidy($0, server: $1) },
         allowed: @escaping (DictationSource) async -> Bool = MacDictation.microphoneAllowed) {
        self.makeLink = makeLink
        self.upload = upload
        self.cleanup = cleanup
        self.allowed = allowed
    }

    nonisolated static func microphoneAllowed(_ source: DictationSource) async -> Bool {
        guard source is MicrophoneSource else { return true }
        return await AVCaptureDevice.requestAccess(for: .audio)
    }

    nonisolated static func defaultSource() -> DictationSource {
        if let file = Instance.dictationFile, let recorded = RecordedSource(wav: URL(fileURLWithPath: file)) { return recorded }
        return MicrophoneSource()
    }

    func start(server: SpeechServer, source: DictationSource) {
        guard phase == .idle else { return }
        phase = .recording
        attempt += 1
        let mine = attempt
        Task {
            let ok = await allowed(source)
            guard mine == attempt, phase == .recording else { return }
            guard ok else { return fail(MacDictation.noMicrophone) }
            let dictation = CloudDictation(link: makeLink(server),
                                           upload: { [upload] in try await upload($0, server) },
                                           local: { _ in nil },
                                           cleanup: { [cleanup] in try await cleanup($0, server) })
            dictation.onPartial = { [weak self, weak dictation] text in
                guard let self, let dictation, self.cloud === dictation, self.phase == .recording else { return }
                self.onText?(text)
            }
            cloud = dictation
            self.source = source
            do {
                try source.start { [weak self, weak dictation] pcm in
                    MainActor.assumeIsolated {
                        guard let self, let dictation, self.cloud === dictation, self.phase == .recording else { return }
                        dictation.append(pcm: pcm)
                    }
                }
            } catch {
                return fail((error as? SpeechError).flatMap { if case .failed(let m) = $0 { return m } else { return nil } } ?? error.localizedDescription)
            }
            dictation.start()
        }
    }

    func stop() {
        guard phase == .recording else { return }
        guard let dictation = cloud else { return cancel() }
        phase = .finishing
        source?.stop()
        Task {
            let text = await dictation.finish()
            guard cloud === dictation, phase == .finishing else { return }
            if let text, !text.isEmpty { onText?(text) } else { onProblem?(MacDictation.noAnswer) }
            reset()
        }
    }

    func cancel() {
        guard phase != .idle else { return }
        reset()
    }

    private func fail(_ message: String) {
        onProblem?(message)
        reset()
    }

    private func reset() {
        attempt += 1
        source?.stop()
        source = nil
        cloud?.cancel()
        cloud = nil
        phase = .idle
    }
}
