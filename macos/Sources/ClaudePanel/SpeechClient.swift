import Foundation

struct SpeechServer: Codable, Equatable, Sendable {
    let url: String
    let token: String

    init(url: String, token: String) {
        self.url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(url: try c.decodeIfPresent(String.self, forKey: .url) ?? "",
                  token: try c.decodeIfPresent(String.self, forKey: .token) ?? "")
    }

    private var base: URLComponents? {
        guard let c = URLComponents(string: url), let host = c.host, !host.isEmpty, c.user == nil, c.password == nil,
              c.query == nil, c.fragment == nil else { return nil }
        let scheme = c.scheme?.lowercased()
        let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
        guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
        return c
    }

    var isSet: Bool { base != nil }

    private func route(_ path: String, socket: Bool) -> URLComponents? {
        guard var c = base else { return nil }
        let secure = c.scheme?.lowercased() == "https"
        if socket { c.scheme = secure ? "wss" : "ws" }
        var prefix = c.path
        while prefix.hasSuffix("/") { prefix.removeLast() }
        c.path = prefix + path
        return c
    }

    var realtimeURL: URL? {
        guard var c = route("/v1/realtime", socket: true) else { return nil }
        c.queryItems = [URLQueryItem(name: "intent", value: "transcription")]
        return c.url
    }

    var transcriptionsURL: URL? { route("/v1/audio/transcriptions", socket: false)?.url }

    var cleanupURL: URL? { route("/v1/cleanup", socket: false)?.url }

    func authorize(_ request: inout URLRequest) {
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    }
}

enum SpeechError: Error, Equatable, Sendable {
    case notSet
    case failed(String)
}

struct RealtimeTranscript: Equatable, Sendable {
    enum Event: Equatable, Sendable {
        case ready
        case partial(String)
        case completed(String)
        case failed(String)
    }

    private var finals: [Int: String] = [:]
    private var currentId: Int?
    private var currentText = ""

    init() {}

    var text: String {
        finals.keys.sorted().compactMap { finals[$0] }.joined() + currentText
    }

    mutating func receive(_ message: String) -> Event? {
        guard let data = message.data(using: .utf8),
              let e = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = e["type"] as? String else { return nil }
        switch type {
        case "transcription_session.updated":
            return .ready
        case "transcription.segment":
            guard let id = e["segment_id"] as? Int, let t = e["text"] as? String else { return nil }
            if e["is_final"] as? Bool == true {
                finals[id] = t
                if currentId == id { currentId = nil; currentText = "" }
            } else {
                currentId = id
                currentText = t.trimmingCharacters(in: .punctuationCharacters)
            }
            return .partial(text)
        case "transcription.completed":
            return .completed((e["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
        case "error":
            return .failed((e["error"] as? [String: Any])?["message"] as? String ?? "The speech server reported an error")
        default:
            return nil
        }
    }

    static func json(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    static func sessionUpdate(language: String? = nil) -> String {
        var session: [String: Any] = ["input_audio_format": "pcm16", "turn_detection": NSNull()]
        if let language, !language.isEmpty { session["language"] = language }
        return json(["type": "session.update", "session": session])
    }

    static func append(_ pcm: Data) -> String {
        json(["type": "input_audio_buffer.append", "audio": pcm.base64EncodedString()])
    }

    static let done = json(["type": "transcription.done"])
}

enum SpeechUpload {
    static let sampleRate = 16000

    static func wav(pcm16: Data, sampleRate: Int = SpeechUpload.sampleRate) -> Data {
        func le32(_ v: Int) -> Data { withUnsafeBytes(of: UInt32(v).littleEndian) { Data($0) } }
        func le16(_ v: Int) -> Data { withUnsafeBytes(of: UInt16(v).littleEndian) { Data($0) } }
        var d = Data()
        d.append(Data("RIFF".utf8)); d.append(le32(36 + pcm16.count)); d.append(Data("WAVE".utf8))
        d.append(Data("fmt ".utf8)); d.append(le32(16)); d.append(le16(1)); d.append(le16(1))
        d.append(le32(sampleRate)); d.append(le32(sampleRate * 2)); d.append(le16(2)); d.append(le16(16))
        d.append(Data("data".utf8)); d.append(le32(pcm16.count)); d.append(pcm16)
        return d
    }

    static func seconds(pcmBytes: Int, sampleRate: Int = SpeechUpload.sampleRate) -> Double {
        Double(pcmBytes) / Double(sampleRate * 2)
    }

    static func timeout(pcmBytes: Int) -> TimeInterval {
        min(30, 8 + (seconds(pcmBytes: pcmBytes) / 4).rounded(.up))
    }

    static func request(server: SpeechServer, pcm16: Data, boundary: String = "thoth-\(UUID().uuidString)") -> (request: URLRequest, body: Data)? {
        guard let url = server.transcriptionsURL else { return nil }
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n".utf8))
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8))
        body.append(wav(pcm16: pcm16))
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var r = URLRequest(url: url, timeoutInterval: timeout(pcmBytes: pcm16.count))
        r.httpMethod = "POST"
        server.authorize(&r)
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        return (r, body)
    }

    static func text(from data: Data) -> String? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = o["text"] as? String else { return nil }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func transcribe(pcm16: Data, server: SpeechServer, session: URLSession = .shared) async throws -> String {
        guard let (request, body) = request(server: server, pcm16: pcm16) else { throw SpeechError.notSet }
        let (data, response) = try await session.upload(for: request, from: body)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200, let text = text(from: data) else { throw SpeechError.failed("The speech server answered \(code)") }
        return text
    }
}

enum SpeechCleanup {
    static let timeout: TimeInterval = 12

    static func request(server: SpeechServer, text: String) -> URLRequest? {
        guard let url = server.cleanupURL else { return nil }
        var r = URLRequest(url: url, timeoutInterval: timeout)
        r.httpMethod = "POST"
        server.authorize(&r)
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try? JSONSerialization.data(withJSONObject: ["text": text])
        return r
    }

    static func tidy(_ text: String, server: SpeechServer, session: URLSession = .shared) async throws -> String {
        guard let request = request(server: server, text: text) else { throw SpeechError.notSet }
        let (data, response) = try await session.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200, let tidied = SpeechUpload.text(from: data) else { throw SpeechError.failed("The speech server answered \(code)") }
        return tidied
    }
}

@MainActor
protocol RealtimeLink: AnyObject {
    var onPartial: ((String) -> Void)? { get set }
    func start()
    func send(pcm: Data)
    func finish() async throws -> String
    func cancel()
}

@MainActor
final class CloudDictation {
    enum Source: Equatable, Sendable { case realtime, upload, local }

    var onPartial: ((String) -> Void)? {
        didSet { link.onPartial = onPartial }
    }
    private(set) var source: Source?
    private(set) var tidied = false
    private(set) var recorded = Data()
    private let link: RealtimeLink
    private let upload: (Data) async throws -> String
    private let local: (Data) async -> String?
    private let cleanup: (String) async throws -> String
    private var cancelled = false

    init(link: RealtimeLink, upload: @escaping (Data) async throws -> String, local: @escaping (Data) async -> String?,
                cleanup: @escaping (String) async throws -> String) {
        self.link = link
        self.upload = upload
        self.local = local
        self.cleanup = cleanup
    }

    func start() { link.start() }

    func append(pcm: Data) {
        guard !cancelled, !pcm.isEmpty else { return }
        recorded.append(pcm)
        link.send(pcm: pcm)
    }

    func finish() async -> String? {
        if let text = try? await link.finish() { return await tidy(text, .realtime) }
        link.cancel()
        guard !cancelled, !recorded.isEmpty else { return nil }
        if let text = try? await upload(recorded) { return await tidy(text, .upload) }
        guard !cancelled, let text = await local(recorded) else { return nil }
        return done(text, .local)
    }

    private func tidy(_ recognised: String, _ from: Source) async -> String? {
        let text = recognised.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cancelled, !text.isEmpty else { return done(text, from) }
        let cleaned = (try? await cleanup(text))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        tidied = !cleaned.isEmpty
        return done(cleaned.isEmpty ? text : cleaned, from)
    }

    func cancel() {
        cancelled = true
        link.onPartial = nil
        link.cancel()
    }

    private func done(_ text: String, _ from: Source) -> String? {
        guard !cancelled else { return nil }
        source = from
        return text
    }
}

@MainActor
final class RealtimeSocket: RealtimeLink {
    var onPartial: ((String) -> Void)?
    private let server: SpeechServer
    private let session: URLSession
    private let language: String?
    private let finishTimeout: Duration
    private var task: URLSessionWebSocketTask?
    private var transcript = RealtimeTranscript()
    private var ready = false
    private var ending = false
    private var pending: [Data] = []
    private var failure: String?
    private var waiter: CheckedContinuation<String, Error>?
    private var deadline: Task<Void, Never>?

    init(server: SpeechServer, language: String? = nil, finishTimeout: Duration = .seconds(8), session: URLSession = .shared) {
        self.server = server
        self.language = language
        self.finishTimeout = finishTimeout
        self.session = session
    }

    func start() {
        guard task == nil, failure == nil else { return }
        guard let url = server.realtimeURL else { return fail("The speech server address is not valid") }
        var request = URLRequest(url: url, timeoutInterval: 10)
        server.authorize(&request)
        let t = session.webSocketTask(with: request)
        t.maximumMessageSize = 1 << 20
        task = t
        t.resume()
        send(text: RealtimeTranscript.sessionUpdate(language: language))
        receive(on: t)
    }

    func send(pcm: Data) {
        guard failure == nil, task != nil, !ending else { return }
        if ready { send(text: RealtimeTranscript.append(pcm)) } else { pending.append(pcm) }
    }

    func finish() async throws -> String {
        if let failure { throw SpeechError.failed(failure) }
        guard task != nil, !ending else { throw SpeechError.failed("The speech server is not connected") }
        ending = true
        let timeout = finishTimeout
        return try await withCheckedThrowingContinuation { continuation in
            waiter = continuation
            deadline = Task { [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.fail("The speech server did not answer in time")
            }
            if ready { send(text: RealtimeTranscript.done) }
        }
    }

    func cancel() {
        onPartial = nil
        close(.goingAway)
        resume(.failure(SpeechError.failed("Cancelled")))
    }

    private func close(_ code: URLSessionWebSocketTask.CloseCode) {
        deadline?.cancel()
        deadline = nil
        task?.cancel(with: code, reason: nil)
        task = nil
        pending = []
    }

    private func resume(_ result: Result<String, Error>) {
        let w = waiter
        waiter = nil
        w?.resume(with: result)
    }

    private func fail(_ message: String) {
        guard failure == nil else { return }
        failure = message
        close(.goingAway)
        resume(.failure(SpeechError.failed(message)))
    }

    private func send(text: String) {
        task?.send(.string(text)) { [weak self] error in
            guard let error else { return }
            Task { @MainActor in self?.fail(error.localizedDescription) }
        }
    }

    private func receive(on t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.task === t else { return }
                switch result {
                case .failure(let error):
                    self.fail(error.localizedDescription)
                case .success(let message):
                    if case .string(let text) = message { self.handle(text) }
                    if self.task === t { self.receive(on: t) }
                }
            }
        }
    }

    private func handle(_ text: String) {
        switch transcript.receive(text) {
        case .ready:
            ready = true
            for pcm in pending { send(text: RealtimeTranscript.append(pcm)) }
            pending = []
            if ending { send(text: RealtimeTranscript.done) }
        case .partial(let soFar):
            onPartial?(soFar)
        case .completed(let final):
            close(.normalClosure)
            resume(.success(final))
        case .failed(let message):
            fail(message)
        case nil:
            break
        }
    }
}
