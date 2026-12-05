import AppKit
import UniformTypeIdentifiers
import QuickLookThumbnailing

enum Attachments {
    static let dir: URL = {
        let u = URL(fileURLWithPath: Instance.home).appendingPathComponent("attachments")
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }()
    static let imageExts: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic"]
    static let docExts: Set<String> = ["pdf", "txt", "md", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "htm", "log", "ipynb",
                                       "py", "js", "ts", "swift", "java", "go", "rs", "c", "cpp", "h", "rb", "sh", "sql"]
    static var allExts: Set<String> { imageExts.union(docExts) }
    static func isImage(_ u: URL) -> Bool { imageExts.contains(u.pathExtension.lowercased()) }

    static func newURL(ext: String) -> URL {
        dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(6)).\(ext)")
    }

    static func importFile(_ url: URL) -> URL? {
        let ext = url.pathExtension.lowercased()
        guard allExts.contains(ext) else { return nil }
        let safe = url.deletingPathExtension().lastPathComponent
            .replacingOccurrences(of: "[^A-Za-z0-9._-]+", with: "-", options: .regularExpression).prefix(60)
        let dst = imageExts.contains(ext) ? newURL(ext: ext)
            : dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(safe).\(ext)")
        do { try FileManager.default.copyItem(at: url, to: dst); return dst } catch { return nil }
    }

    static func importImage(_ image: NSImage) -> URL? {
        guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { return nil }
        let dst = newURL(ext: "png")
        do { try png.write(to: dst); return dst } catch { return nil }
    }

    static func images(from pb: NSPasteboard) -> [URL] {
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
            let files = urls.filter { AttachNote.attachable($0, allowed: allExts) }
            if !files.isEmpty { return files.compactMap(importFile) }
        }
        let hasText = (pb.string(forType: .string)?.isEmpty == false)
        if !hasText, pb.canReadObject(forClasses: [NSImage.self], options: nil),
           let img = (pb.readObjects(forClasses: [NSImage.self], options: nil) as? [NSImage])?.first {
            return [importImage(img)].compactMap { $0 }
        }
        return []
    }

    @discardableResult
    static func tellRejected(from pb: NSPasteboard) -> Bool {
        let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        guard let note = AttachNote.note(AttachNote.rejected(urls, allowed: allExts)) else { return false }
        Toast.error(note)
        return true
    }
}

final class ComposerTextView: NSTextView {
    var onSubmit: (() -> Void)?
    var onImages: (([URL]) -> Void)?
    var onKey: ((NSEvent) -> Bool)?
    var placeholder = "" { didSet { needsDisplay = true; setAccessibilityPlaceholderValue(placeholder) } }

    override func keyDown(with event: NSEvent) {
        if !hasMarkedText(), onKey?(event) == true { return }
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        if isReturn && !event.modifierFlags.contains(.shift) && !hasMarkedText() {
            onSubmit?()
            return
        }
        super.keyDown(with: event)
    }

    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
        super.readablePasteboardTypes + [.png, .tiff, .fileURL]
    }

    override func paste(_ sender: Any?) {
        let imgs = Attachments.images(from: Instance.pasteboard)
        let told = Attachments.tellRejected(from: Instance.pasteboard)
        if !imgs.isEmpty { onImages?(imgs); return }
        if told { return }
        if Instance.background {
            if let s = Instance.pasteboard.string(forType: .string) { insertText(s, replacementRange: selectedRange()) }
            return
        }
        pasteAsPlainText(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let imgs = Attachments.images(from: sender.draggingPasteboard)
        let told = Attachments.tellRejected(from: sender.draggingPasteboard)
        if !imgs.isEmpty { onImages?(imgs); return true }
        if told { return true }
        return super.performDragOperation(sender)
    }

    override func didChangeText() {
        super.didChangeText()
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        if string.isEmpty && !placeholder.isEmpty {
            let attrs: [NSAttributedString.Key: Any] = [.font: font ?? .systemFont(ofSize: 15), .foregroundColor: NSColor.placeholderTextColor]
            (placeholder as NSString).draw(at: NSPoint(x: textContainerInset.width + 5, y: textContainerInset.height), withAttributes: attrs)
        }
    }
}

final class AttachmentChip: NSView {
    let url: URL
    init(url: URL, index: Int, idPrefix: String, onRemove: @escaping () -> Void, onPreview: @escaping () -> Void) {
        self.url = url
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 8
        layer?.borderWidth = 1
        translatesAutoresizingMaskIntoConstraints = false
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel("Attachment \(url.lastPathComponent)")
        setAccessibilityIdentifier("\(idPrefix).attachment.\(index)")

        let picture = Attachments.isImage(url) ? NSImage(contentsOf: url) : NSWorkspace.shared.icon(forFile: url.path)
        let img = NSImageView(image: picture ?? Theme.icon("doc", nil)!)
        if !Attachments.isImage(url) {
            let scale = NSScreen.main?.backingScaleFactor ?? 2
            let req = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 34, height: 34), scale: scale, representationTypes: .thumbnail)
            QLThumbnailGenerator.shared.generateBestRepresentation(for: req) { rep, _ in
                guard let rep else { return }
                DispatchQueue.main.async { img.image = rep.nsImage }
            }
        }
        img.imageScaling = .scaleProportionallyUpOrDown
        img.wantsLayer = true
        img.layer?.cornerRadius = 5
        img.layer?.masksToBounds = true
        img.translatesAutoresizingMaskIntoConstraints = false
        let preview = ActionButton("", symbol: nil) { onPreview() }
        preview.isBordered = false
        preview.translatesAutoresizingMaskIntoConstraints = false
        preview.toolTip = "Preview"
        let shown = url.lastPathComponent.replacingOccurrences(of: "^[0-9]{10,}-", with: "", options: .regularExpression)
        let name = label(shown, .caption, color: .secondaryLabelColor)
        let remove = ActionButton("", symbol: "xmark") { onRemove() }
        remove.isBordered = false
        remove.toolTip = "Remove image"
        remove.setAccessibilityLabel("Remove image")
        remove.setAccessibilityIdentifier("\(idPrefix).attachment.\(index).remove")
        [img, preview, name, remove].forEach { addSubview($0) }
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 44),
            widthAnchor.constraint(lessThanOrEqualToConstant: 220),
            img.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 5),
            img.centerYAnchor.constraint(equalTo: centerYAnchor),
            img.widthAnchor.constraint(equalToConstant: 34), img.heightAnchor.constraint(equalToConstant: 34),
            preview.leadingAnchor.constraint(equalTo: img.leadingAnchor), preview.trailingAnchor.constraint(equalTo: img.trailingAnchor),
            preview.topAnchor.constraint(equalTo: img.topAnchor), preview.bottomAnchor.constraint(equalTo: img.bottomAnchor),
            name.leadingAnchor.constraint(equalTo: img.trailingAnchor, constant: 7),
            name.centerYAnchor.constraint(equalTo: centerYAnchor),
            name.widthAnchor.constraint(lessThanOrEqualToConstant: 140),
            remove.leadingAnchor.constraint(equalTo: name.trailingAnchor, constant: 4),
            remove.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
            remove.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
    override func viewDidChangeEffectiveAppearance() { refresh() }
    override func viewDidMoveToWindow() { refresh() }
    private func refresh() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.borderColor = (Theme.web ? Theme.ink : NSColor.separatorColor).cgColor
            layer?.backgroundColor = Theme.paper.cgColor
        }
    }
}

final class ComposerBox: NSView {
    let text = ComposerTextView()
    let scroll = NSScrollView()
    let send: ActionButton
    let attach: ActionButton
    let mic: ActionButton
    private let dictation: MacDictation
    private let dictationSource: () -> DictationSource
    private var dictationDraft = ""
    private var speechWatch: NSObjectProtocol?
    private var closeWatch: NSObjectProtocol?
    private let strip = NSStackView()
    private var heightC: NSLayoutConstraint!
    private(set) var attachments: [URL] = []
    var minHeight: CGFloat = 60
    var maxHeight: CGFloat = 220
    private let idPrefix: String
    var interceptSend: ((String, [String]) -> Bool)?
    private var submitAction: (() -> Void)?
    private var dragging = false { didSet { refreshColors() } }
    private var draftWork: DispatchWorkItem?
    var draftKey: String? {
        willSet {
            if newValue != draftKey, !sameSession { dictation.cancel() }
            if newValue != draftKey, draftWork?.isCancelled == false { draftWork?.cancel(); saveDraftNow() }
        }
        didSet { if !withoutLoad { loadDraft() } }
    }

    init(placeholder: String, fontSize: CGFloat = 15, idPrefix: String, dictation: MacDictation? = nil,
         dictationSource: @escaping () -> DictationSource = MacDictation.defaultSource, onSend: @escaping (String, [String]) -> Void) {
        self.idPrefix = idPrefix
        self.dictation = dictation ?? MacDictation()
        self.dictationSource = dictationSource
        send = ActionButton("", symbol: "arrow.up", prominent: true) {}
        attach = ActionButton("", symbol: "paperclip") {}
        mic = ActionButton("", symbol: "mic") {}
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 16
        layer?.borderWidth = 1
        translatesAutoresizingMaskIntoConstraints = false
        registerForDraggedTypes([.fileURL, .png, .tiff])

        text.font = .systemFont(ofSize: fontSize)
        text.placeholder = placeholder
        text.isRichText = false
        text.allowsUndo = true
        text.drawsBackground = false
        text.textContainerInset = NSSize(width: 8, height: 10)
        text.isVerticallyResizable = true
        text.isHorizontallyResizable = false
        text.autoresizingMask = [.width]
        text.textContainer?.widthTracksTextView = true
        text.isAutomaticQuoteSubstitutionEnabled = false
        text.isAutomaticDashSubstitutionEnabled = false
        text.setAccessibilityIdentifier("\(idPrefix).input")
        scroll.documentView = text
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.translatesAutoresizingMaskIntoConstraints = false

        strip.orientation = .horizontal
        strip.spacing = 6
        strip.alignment = .centerY
        strip.translatesAutoresizingMaskIntoConstraints = false
        strip.isHidden = true

        send.bezelStyle = .circular
        send.toolTip = "Send (Enter)"
        send.setAccessibilityIdentifier("\(idPrefix).send")
        attach.isBordered = false
        attach.toolTip = "Attach images or files (or paste / drop them here)"
        attach.setAccessibilityLabel("Attach files")
        attach.setAccessibilityIdentifier("\(idPrefix).attach")

        mic.isBordered = false
        mic.isHidden = true
        mic.setAccessibilityIdentifier("\(idPrefix).mic")
        showDictation(.idle)

        [strip, scroll, mic, attach, send].forEach { addSubview($0) }
        heightC = scroll.heightAnchor.constraint(equalToConstant: minHeight)
        NSLayoutConstraint.activate([
            strip.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            strip.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            strip.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -12),
            scroll.topAnchor.constraint(equalTo: strip.bottomAnchor, constant: 2),
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            heightC,
            send.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            send.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
            attach.trailingAnchor.constraint(equalTo: send.leadingAnchor, constant: -4),
            attach.centerYAnchor.constraint(equalTo: send.centerYAnchor),
            mic.trailingAnchor.constraint(equalTo: attach.leadingAnchor, constant: -4),
            mic.centerYAnchor.constraint(equalTo: send.centerYAnchor),
        ])
        compact = [scroll.trailingAnchor.constraint(equalTo: send.leadingAnchor, constant: -6),
                   scroll.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6)]
        tall = [scroll.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
                scroll.bottomAnchor.constraint(equalTo: send.topAnchor, constant: -4)]
        NSLayoutConstraint.activate(compact)
        stripHeight = strip.heightAnchor.constraint(equalToConstant: 0)
        stripHeight.isActive = true

        let submit = { [weak self] in
            guard let self else { return }
            let t = self.text.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty || !self.attachments.isEmpty else { return }
            self.dictation.cancel()
            if self.interceptSend?(t, self.attachments.map(\.path)) == true { return }
            onSend(t, self.attachments.map(\.path))
            self.clear()
        }
        submitAction = submit
        text.onSubmit = submit
        send.handler = submit
        text.onImages = { [weak self] urls in self?.add(urls) }
        attach.handler = { [weak self] in self?.pickImages() }
        mic.handler = { [weak self] in self?.toggleDictation() }
        self.dictation.onPhase = { [weak self] in self?.showDictation($0) }
        self.dictation.onText = { [weak self] spoken in
            guard let self else { return }
            self.setText(DictationText.join(self.dictationDraft, spoken))
        }
        self.dictation.onProblem = { Toast.show($0) }
        speechWatch = NotificationCenter.default.addObserver(forName: SpeechSettings.changed, object: nil, queue: .main) { [weak self] _ in
            self?.refreshMic()
        }
        refreshMic()
        NotificationCenter.default.addObserver(forName: NSText.didChangeNotification, object: text, queue: .main) { [weak self] _ in
            self?.fit(); self?.scheduleDraft()
        }
        refreshColors()
    }
    required init?(coder: NSCoder) { fatalError() }
    private var stripHeight: NSLayoutConstraint!
    private var compact: [NSLayoutConstraint] = []
    private var tall: [NSLayoutConstraint] = []
    private(set) var accessory: NSView?

    func setAccessory(_ view: NSView?) {
        guard view !== accessory else { return }
        accessory?.removeFromSuperview()
        accessory = view
        if let view {
            addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
                view.centerYAnchor.constraint(equalTo: send.centerYAnchor),
                view.trailingAnchor.constraint(lessThanOrEqualTo: attach.leadingAnchor, constant: -8),
            ])
            NSLayoutConstraint.deactivate(compact)
            NSLayoutConstraint.activate(tall)
        } else {
            NSLayoutConstraint.deactivate(tall)
            NSLayoutConstraint.activate(compact)
        }
    }

    deinit {
        if let speechWatch { NotificationCenter.default.removeObserver(speechWatch) }
        if let closeWatch { NotificationCenter.default.removeObserver(closeWatch) }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let closeWatch { NotificationCenter.default.removeObserver(closeWatch) }
        closeWatch = nil
        guard let window else { return dictation.cancel() }
        closeWatch = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
            self?.dictation.cancel()
        }
        SpeechSettings.shared.refresh()
    }

    private func refreshMic() {
        let set = SpeechSettings.shared.server != nil
        mic.isHidden = !set
        if !set { dictation.cancel() }
    }

    private func showDictation(_ phase: MacDictation.Phase) {
        let recording = phase == .recording
        mic.image = Theme.icon(recording ? "stop.circle.fill" : "mic", recording ? "Stop dictation" : "Dictate")
        mic.contentTintColor = recording ? .systemRed : nil
        mic.isEnabled = phase != .finishing
        text.isEditable = phase == .idle
        mic.toolTip = recording ? "Stop dictation" : phase == .finishing ? "Turning your words into text…" : "Dictate"
        mic.setAccessibilityLabel(recording ? "Stop dictation" : "Dictate")
        mic.setAccessibilityValue(phase == .idle ? "idle" : recording ? "recording" : "finishing")
    }

    private func toggleDictation() {
        switch dictation.phase {
        case .idle:
            guard let server = SpeechSettings.shared.server else { return }
            dictationDraft = text.string
            dictation.start(server: server, source: dictationSource())
        case .recording:
            dictation.stop()
        case .finishing:
            break
        }
    }

    func add(_ urls: [URL]) { setAttachments(attachments + urls) }

    func submit() { submitAction?() }

    func clear() {
        text.string = ""
        setAttachments([])
        saveDraftNow()
        fit()
    }

    func setText(_ t: String) {
        text.string = t
        text.setSelectedRange(NSRange(location: (t as NSString).length, length: 0))
        text.needsDisplay = true
        saveDraftNow()
        fit()
    }

    func setDraft(_ t: String, files: [URL]) {
        guard text.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        text.string = t
        if dictation.phase != .idle { dictationDraft = t }
        setAttachments(files.filter { FileManager.default.fileExists(atPath: $0.path) })
        saveDraftNow()
        fit()
    }

    func restoreFailed(_ t: String, files: [String], key: String?) {
        guard let key else { return }
        let keep = files.filter { FileManager.default.fileExists(atPath: $0) }
        if key == draftKey {
            let now = text.string
            text.string = Self.joinDraft(t, now)
            if dictation.phase != .idle { dictationDraft = Self.joinDraft(t, dictationDraft) }
            setAttachments((keep + attachments.map(\.path).filter { !keep.contains($0) }).map { URL(fileURLWithPath: $0) })
            text.setSelectedRange(NSRange(location: (text.string as NSString).length, length: 0))
            saveDraftNow()
            fit()
            return
        }
        let d = UserDefaults.standard
        d.set(Self.joinDraft(t, d.string(forKey: "draft.\(key)") ?? ""), forKey: "draft.\(key)")
        let old = d.stringArray(forKey: "draftFiles.\(key)") ?? []
        let all = keep + old.filter { !keep.contains($0) }
        if !all.isEmpty { d.set(all, forKey: "draftFiles.\(key)") }
    }
    static func joinDraft(_ failed: String, _ now: String) -> String {
        now.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? failed : failed + "\n\n" + now
    }

    private func setAttachments(_ urls: [URL], focus: Bool = true) {
        attachments = urls
        strip.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for (i, u) in urls.enumerated() {
            let chip = AttachmentChip(url: u, index: i + 1, idPrefix: idPrefix,
                                      onRemove: { [weak self] in self?.setAttachments((self?.attachments ?? []).filter { $0 != u }) },
                                      onPreview: { NSWorkspace.shared.open(u) })
            strip.addArrangedSubview(chip)
        }
        strip.isHidden = urls.isEmpty
        stripHeight.constant = urls.isEmpty ? 0 : 44
        scheduleDraft()
        if focus { window?.makeFirstResponder(text) }
    }

    private func pickImages() {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.canChooseDirectories = false
        p.allowedContentTypes = Attachments.allExts.compactMap { UTType(filenameExtension: $0) }
        p.prompt = "Attach"
        guard let w = window else { return }
        p.beginSheetModal(for: w) { [weak self] r in
            guard r == .OK else { return }
            self?.add(p.urls.compactMap(Attachments.importFile))
        }
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        let ok = sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self, NSImage.self], options: nil)
        dragging = ok
        return ok ? .copy : []
    }
    override func draggingExited(_ sender: NSDraggingInfo?) { dragging = false }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        dragging = false
        let imgs = Attachments.images(from: sender.draggingPasteboard)
        let told = Attachments.tellRejected(from: sender.draggingPasteboard)
        add(imgs)
        return !imgs.isEmpty || told
    }

    private func scheduleDraft() {
        draftWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.saveDraftNow() }
        draftWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: w)
    }
    private func saveDraftNow() {
        guard let k = draftKey else { return }
        let d = UserDefaults.standard
        let t = text.string
        if t.isEmpty { d.removeObject(forKey: "draft.\(k)") } else { d.set(t, forKey: "draft.\(k)") }
        if attachments.isEmpty { d.removeObject(forKey: "draftFiles.\(k)") } else { d.set(attachments.map(\.path), forKey: "draftFiles.\(k)") }
    }
    private func loadDraft() {
        guard let k = draftKey else { return }
        text.string = UserDefaults.standard.string(forKey: "draft.\(k)") ?? ""
        text.setSelectedRange(NSRange(location: (text.string as NSString).length, length: 0))
        let files = (UserDefaults.standard.stringArray(forKey: "draftFiles.\(k)") ?? [])
            .filter { FileManager.default.fileExists(atPath: $0) }.map { URL(fileURLWithPath: $0) }
        setAttachments(files, focus: false)
        fit()
    }
    func moveDraft(to key: String) {
        guard let old = draftKey, old != key else { return }
        draftWork?.cancel()
        if text.string.isEmpty && attachments.isEmpty {
            sameSession = true; draftKey = key; sameSession = false
            return
        }
        let d = UserDefaults.standard
        if d.string(forKey: "draft.\(key)") != nil || d.stringArray(forKey: "draftFiles.\(key)") != nil {
            if old.hasPrefix("@") { d.removeObject(forKey: "draft.\(old)"); d.removeObject(forKey: "draftFiles.\(old)") }
            draftKey = key; return
        }
        UserDefaults.standard.removeObject(forKey: "draft.\(old)")
        UserDefaults.standard.removeObject(forKey: "draftFiles.\(old)")
        withoutLoad = true; sameSession = true; draftKey = key; withoutLoad = false; sameSession = false
        saveDraftNow()
    }
    private var withoutLoad = false
    private var sameSession = false

    private func fit() {
        guard let lm = text.layoutManager, let tc = text.textContainer else { return }
        lm.ensureLayout(for: tc)
        let h = lm.usedRect(for: tc).height + text.textContainerInset.height * 2 + 4
        heightC.constant = min(max(h, minHeight), maxHeight)
    }

    override func viewDidChangeEffectiveAppearance() { refreshColors() }
    private func refreshColors() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.backgroundColor = Theme.panel.cgColor
            layer?.borderColor = (dragging ? Theme.you : Theme.web ? Theme.ink : NSColor.separatorColor).cgColor
            layer?.borderWidth = Theme.web ? (dragging ? 3 : 2) : (dragging ? 2 : 1)
            Theme.hardShadow(layer, flipped: isFlipped)
        }
    }
}
