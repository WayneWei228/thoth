import AppKit

struct BrainDevice: Codable, Hashable {
    let name: String
    let os: String?
    let transport: String?
    let last_sync: Double?
    let ok: Int?
    let error: String?
    let sessions: Int?
    let silent: Bool?
    let reconnect: Bool?
    let online: Bool?
    let last_heartbeat: Double?
    var removed: Bool? = nil
    var canKeep: Bool? = nil
}

struct BrainSession: Codable, Hashable {
    let device: String
    let agent: String
    let sid: String
    let cwd: String?
    let project: String?
    let title: String?
    let first_prompt: String?
    let last_prompt: String?
    let last_reply: String?
    let updated: String?
    let mtime: Double?

    var sid8: String { String(sid.prefix(8)) }

    var displayTitle: String {
        if let t = title, !t.isEmpty { return t }
        return first_prompt ?? sid
    }
    var projectName: String {
        let p = project ?? ""
        if p.hasPrefix("git:") { return String(p.dropFirst(4)) }
        if p.hasPrefix("folder:") { return String(p.dropFirst(7)) }
        return p.isEmpty ? "No project" : p
    }
}

struct BrainHandoff: Codable {
    let id: String
    let status: String?
    let result: String?
    let target_path: String?
}

final class FadeView: NSView {
    private let gradient = CAGradientLayer()
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        gradient.startPoint = CGPoint(x: 0, y: 0.5)
        gradient.endPoint = CGPoint(x: 1, y: 0.5)
        layer?.addSublayer(gradient)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func layout() {
        super.layout()
        gradient.frame = bounds
    }
    override func updateLayer() {
        let c = Theme.paper
        effectiveAppearance.performAsCurrentDrawingAppearance {
            gradient.colors = [c.withAlphaComponent(0).cgColor, c.cgColor]
        }
    }
    override var wantsUpdateLayer: Bool { true }
}

final class LiveSearchField: NSSearchField {
    var onChange: (() -> Void)?
    override var stringValue: String {
        didSet { onChange?() }
    }
    override var objectValue: Any? {
        didSet { onChange?() }
    }
    override func setAccessibilityValue(_ value: Any?) {
        super.setAccessibilityValue(value)
        if let v = value as? String, v != stringValue { stringValue = v }
        onChange?()
    }
    override func textDidChange(_ notification: Notification) {
        super.textDidChange(notification)
        onChange?()
    }
}

struct EverywhereCache {
    struct Saved: Codable {
        let devices: [BrainDevice]
        let sessions: [BrainSession]
    }
    let url: URL
    init(url: URL = URL(fileURLWithPath: Instance.home).appendingPathComponent("all-devices.json")) { self.url = url }

    func load() -> Saved? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Saved.self, from: data)
    }

    func save(devices: [BrainDevice], sessions: [BrainSession]) {
        guard let data = try? JSONEncoder().encode(Saved(devices: devices, sessions: sessions)) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let tmp = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString)")
        let fd = open(tmp.path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return }
        let h = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        let wrote = (try? h.write(contentsOf: data)) != nil
        try? h.close()
        if !wrote || rename(tmp.path, url.path) != 0 { unlink(tmp.path) }
    }

    static func isUnfiltered(_ query: [String: String]) -> Bool { Set(query.keys).isSubset(of: ["limit"]) }
}

final class EverywhereViewController: NSViewController {
    private let search = LiveSearchField()
    private let devicePopup = NSPopUpButton()
    private let agentControl = NSSegmentedControl(labels: ["All", "Claude", "Codex", "oh-my-pi"], trackingMode: .selectOne, target: nil, action: nil)
    private let devicesRow = NSStackView()
    private let stripScroll = NSScrollView()
    private let fade = FadeView()
    private let countLabel = label("", .body, weight: .semibold, color: .secondaryLabelColor)
    private lazy var leftBtn: NSButton = {
        let b = arrowButton("chevron.left", "Scroll computers left", -1)
        b.setAccessibilityIdentifier("everywhere.devices.left")
        return b
    }()
    private lazy var rightBtn: NSButton = {
        let b = arrowButton("chevron.right", "Scroll computers right", 1)
        b.setAccessibilityIdentifier("everywhere.devices.right")
        return b
    }()
    private let stack = NSStackView()
    private let status = label("", .body, color: .secondaryLabelColor)
    private let spinner = NSProgressIndicator()
    private var loadingDevices = false
    private var loadingSessions = false
    private var devicesAgain = false
    private var querySeq = 0
    private let silentNote = label("", .body, color: .systemOrange)
    private var devices: [BrainDevice] = []
    private var removing = InFlight()
    private var results: [BrainSession] = []
    private var pending: DispatchWorkItem?
    private let cache: EverywhereCache
    private var unfiltered: [BrainSession]?
    private var devicesKnown = false

    init(cache: EverywhereCache = EverywhereCache()) {
        self.cache = cache
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    var statusText: String { status.stringValue }
    var shownSessions: Int { stack.arrangedSubviews.reduce(0) { $0 + (($1 as? NSStackView)?.arrangedSubviews.count ?? 1) - 1 } }
    var shownDevices: [String] {
        devicesRow.arrangedSubviews.map { $0.accessibilityIdentifier().replacingOccurrences(of: "everywhere.deviceChip.", with: "") }
    }

    override func loadView() {
        let root = NSView()
        let title = label("All Devices", .title, weight: .semibold)
        title.setAccessibilityIdentifier("everywhere.title")
        let sub = label("Every Claude Code, Codex and oh-my-pi session on every device, from your brain. Add a computer here, or remove one.", .body, color: .secondaryLabelColor)

        search.placeholderString = "Search all sessions (title, request, reply, folder)"
        search.translatesAutoresizingMaskIntoConstraints = false
        search.target = self
        search.action = #selector(queryChanged)
        search.sendsSearchStringImmediately = true
        search.onChange = { [weak self] in self?.queryChanged() }
        search.setAccessibilityIdentifier("everywhere.search")
        devicePopup.translatesAutoresizingMaskIntoConstraints = false
        devicePopup.target = self
        devicePopup.action = #selector(queryChanged)
        devicePopup.setAccessibilityIdentifier("everywhere.device")
        agentControl.selectedSegment = 0
        agentControl.target = self
        agentControl.action = #selector(queryChanged)
        agentControl.translatesAutoresizingMaskIntoConstraints = false
        agentControl.setAccessibilityIdentifier("everywhere.agent")
        let syncBtn = ActionButton("Sync Now", symbol: "arrow.triangle.2.circlepath") { [weak self] in self?.syncNow() }
        syncBtn.setAccessibilityIdentifier("everywhere.sync")
        let addBtn = ActionButton("Add Computer", symbol: "plus", prominent: true) { [weak self] in self?.addDevice() }
        addBtn.toolTip = "Connect another computer to your brain"
        addBtn.setAccessibilityIdentifier("everywhere.addDevice")
        status.setAccessibilityIdentifier("everywhere.status")
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.setAccessibilityIdentifier("everywhere.loading")
        spinner.setAccessibilityLabel("Loading")

        silentNote.setAccessibilityIdentifier("everywhere.silent")
        countLabel.setAccessibilityIdentifier("everywhere.devices.count")
        countLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        devicesRow.orientation = .horizontal
        devicesRow.spacing = Theme.Space.s
        devicesRow.alignment = .centerY
        devicesRow.translatesAutoresizingMaskIntoConstraints = false
        devicesRow.setAccessibilityIdentifier("everywhere.devices")
        stripScroll.drawsBackground = false
        stripScroll.hasVerticalScroller = false
        stripScroll.hasHorizontalScroller = false
        stripScroll.verticalScrollElasticity = .none
        stripScroll.translatesAutoresizingMaskIntoConstraints = false
        stripScroll.documentView = devicesRow
        stripScroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(stripMoved), name: NSView.boundsDidChangeNotification, object: stripScroll.contentView)
        Backend.shared.onDevicesChanged.append { [weak self] in self?.devicesPushed() }
        fade.translatesAutoresizingMaskIntoConstraints = false

        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.translatesAutoresizingMaskIntoConstraints = false
        let doc = FlippedView()
        doc.translatesAutoresizingMaskIntoConstraints = false
        scroll.documentView = doc
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = Theme.Space.l
        stack.translatesAutoresizingMaskIntoConstraints = false
        doc.addSubview(stack)

        [title, sub, countLabel, silentNote, leftBtn, rightBtn, stripScroll, fade, addBtn, syncBtn, search, devicePopup, agentControl, status, spinner, scroll].forEach { root.addSubview($0) }
        NSLayoutConstraint.activate([
            title.topAnchor.constraint(equalTo: root.topAnchor, constant: 44),
            title.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 32),
            sub.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 4),
            sub.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            sub.trailingAnchor.constraint(lessThanOrEqualTo: root.trailingAnchor, constant: -32),
            title.trailingAnchor.constraint(lessThanOrEqualTo: syncBtn.leadingAnchor, constant: -16),
            syncBtn.trailingAnchor.constraint(equalTo: addBtn.leadingAnchor, constant: -8),
            syncBtn.centerYAnchor.constraint(equalTo: title.centerYAnchor),
            addBtn.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -32),
            addBtn.centerYAnchor.constraint(equalTo: title.centerYAnchor),
            countLabel.topAnchor.constraint(equalTo: sub.bottomAnchor, constant: 18),
            countLabel.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            silentNote.firstBaselineAnchor.constraint(equalTo: countLabel.firstBaselineAnchor),
            silentNote.leadingAnchor.constraint(equalTo: countLabel.trailingAnchor, constant: 6),
            silentNote.trailingAnchor.constraint(lessThanOrEqualTo: leftBtn.leadingAnchor, constant: -10),
            rightBtn.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -32),
            rightBtn.centerYAnchor.constraint(equalTo: countLabel.centerYAnchor),
            leftBtn.trailingAnchor.constraint(equalTo: rightBtn.leadingAnchor, constant: -6),
            leftBtn.centerYAnchor.constraint(equalTo: countLabel.centerYAnchor),
            stripScroll.topAnchor.constraint(equalTo: countLabel.bottomAnchor, constant: 10),
            stripScroll.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            stripScroll.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -32),
            stripScroll.heightAnchor.constraint(equalToConstant: 44),
            devicesRow.topAnchor.constraint(equalTo: stripScroll.contentView.topAnchor),
            devicesRow.leadingAnchor.constraint(equalTo: stripScroll.contentView.leadingAnchor),
            devicesRow.heightAnchor.constraint(equalToConstant: 44),
            fade.topAnchor.constraint(equalTo: stripScroll.topAnchor),
            fade.trailingAnchor.constraint(equalTo: stripScroll.trailingAnchor),
            fade.widthAnchor.constraint(equalToConstant: 56),
            fade.heightAnchor.constraint(equalToConstant: 44),
            search.topAnchor.constraint(equalTo: stripScroll.bottomAnchor, constant: 12),
            search.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            search.trailingAnchor.constraint(equalTo: devicePopup.leadingAnchor, constant: -10),
            devicePopup.centerYAnchor.constraint(equalTo: search.centerYAnchor),
            devicePopup.widthAnchor.constraint(equalToConstant: 170),
            devicePopup.trailingAnchor.constraint(equalTo: agentControl.leadingAnchor, constant: -10),
            agentControl.centerYAnchor.constraint(equalTo: search.centerYAnchor),
            agentControl.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -32),
            status.topAnchor.constraint(equalTo: search.bottomAnchor, constant: 8),
            status.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            status.trailingAnchor.constraint(lessThanOrEqualTo: root.trailingAnchor, constant: -56),
            spinner.leadingAnchor.constraint(equalTo: status.trailingAnchor, constant: 8),
            spinner.centerYAnchor.constraint(equalTo: status.centerYAnchor),
            scroll.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 10),
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            doc.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            doc.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            stack.topAnchor.constraint(equalTo: doc.topAnchor),
            stack.leadingAnchor.constraint(equalTo: doc.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: doc.trailingAnchor, constant: -32),
            stack.bottomAnchor.constraint(equalTo: doc.bottomAnchor, constant: -32),
        ])
        view = root
        showCached()
    }

    private func showCached() {
        guard let saved = cache.load() else { return }
        devices = saved.devices
        results = saved.sessions
        unfiltered = saved.sessions
        devicesKnown = true
        renderDevices()
        render()
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        reload()
    }

    override func viewDidLayout() {
        super.viewDidLayout()
        stripMoved()
    }

    private func arrowButton(_ symbol: String, _ name: String, _ dir: CGFloat) -> NSButton {
        let b = ActionButton("", symbol: symbol) { [weak self] in self?.scrollStrip(dir) }
        b.isBordered = false
        b.contentTintColor = .secondaryLabelColor
        b.toolTip = name
        b.setAccessibilityLabel(name)
        b.translatesAutoresizingMaskIntoConstraints = false
        b.widthAnchor.constraint(equalToConstant: 24).isActive = true
        return b
    }

    private func scrollStrip(_ dir: CGFloat) {
        let clip = stripScroll.contentView
        let maxX = max(0, devicesRow.fittingSize.width - clip.bounds.width)
        let want = clip.bounds.origin.x + dir * clip.bounds.width * 0.8
        let edges = devicesRow.arrangedSubviews.map(\.frame.minX)
        let now = clip.bounds.origin.x
        let snapped = (dir > 0 ? edges.last { $0 <= want && $0 > now + 1 } : edges.first { $0 >= want && $0 < now - 1 }) ?? want
        let x = min(maxX, max(0, snapped))
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.25
            clip.animator().setBoundsOrigin(NSPoint(x: x, y: clip.bounds.origin.y))
        }
        stripScroll.reflectScrolledClipView(clip)
    }

    @objc private func stripMoved() {
        let clip = stripScroll.contentView
        let more = devicesRow.fittingSize.width - clip.bounds.width
        let x = clip.bounds.origin.x
        leftBtn.isHidden = more <= 1
        rightBtn.isHidden = more <= 1
        leftBtn.isEnabled = x > 1
        rightBtn.isEnabled = x < more - 1
        fade.isHidden = x >= more - 1
    }

    func reload() {
        guard isViewLoaded else { return }
        if !loadingDevices { loadDevices() }
        if !loadingSessions { runQuery() }
    }

    static let brainDown = "The central brain is not running. Start it with: python3 brain/brain.py serve"
    static let brainTimeout: TimeInterval = 10

    private var localDevice: String? { devices.first { $0.transport == "local" }?.name }

    private func showLoading() {
        let busy = loadingDevices || loadingSessions
        if busy { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
        if busy && status.stringValue.isEmpty { status.stringValue = "Loading devices and sessions…" }
    }

    private func devicesPushed() {
        guard isViewLoaded else { return }
        if loadingDevices { devicesAgain = true } else { loadDevices() }
        runQuery()
    }

    private func loadAgainIfPushed() {
        guard devicesAgain else { return }
        devicesAgain = false
        loadDevices()
    }

    private func loadDevices() {
        loadingDevices = true
        showLoading()
        Backend.shared.get("api/deviceList", as: [BrainDevice].self, timeout: Self.brainTimeout) { [weak self] list in
            guard let self else { return }
            self.loadingDevices = false
            defer { self.showLoading(); self.loadAgainIfPushed() }
            guard let list else {
                self.devices = []
                self.devicesKnown = false
                self.renderDevices()
                self.status.stringValue = Self.brainDown
                return
            }
            self.devicesKnown = true
            if self.status.stringValue == Self.brainDown { self.status.stringValue = self.loadingSessions ? "" : self.summary }
            let local = self.localDevice
            self.devices = list
            self.renderDevices()
            if self.localDevice != local { self.render() }
            self.saveCache()
        }
    }

    private func renderDevices() {
        devicesRow.arrangedSubviews.forEach { $0.removeFromSuperview() }
        countLabel.stringValue = devices.isEmpty ? "" : "\(devices.count) computer\(devices.count == 1 ? "" : "s")"
        let selected = devicePopup.titleOfSelectedItem
        devicePopup.removeAllItems()
        devicePopup.addItem(withTitle: "All devices")
        for d in devices {
            devicePopup.addItem(withTitle: d.name)
            let chip = CardView()
            chip.accessibleName = "Device \(d.name)"
            chip.setAccessibilityIdentifier("everywhere.deviceChip.\(d.name)")
            chip.onClick = { [weak self] in
                self?.devicePopup.selectItem(withTitle: d.name)
                self?.queryChanged()
            }
            let kept = d.removed == true
            let silent = !kept && d.ok == 1 && d.silent == true
            let offline = !kept && d.online == false && d.transport != "local" && (d.ok == 1 || (d.error ?? "").isEmpty)
            let dot = StatusDot()
            dot.state = kept || offline || silent ? .stopped : d.ok == 1 ? .idle : .needs
            let isWin = (d.os ?? "").lowercased().contains("windows")
            let icon = NSImageView(image: Theme.icon(isWin ? "pc" : "laptopcomputer", nil)!)
            icon.contentTintColor = .secondaryLabelColor
            icon.translatesAutoresizingMaskIntoConstraints = false
            let name = label(d.name + (d.transport == "local" ? " (this Mac)" : ""), .body, weight: .semibold)
            name.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
            let synced = d.last_sync.map { ago($0 * 1000) } ?? "never"
            let seen = (d.last_heartbeat ?? d.last_sync).map { "Offline · last seen \(ago($0 * 1000))" } ?? "Offline"
            let detail = label(kept ? "\(d.sessions ?? 0) sessions kept · removed"
                               : offline ? "\(d.sessions ?? 0) sessions · \(seen)"
                               : silent ? "\(d.sessions ?? 0) sessions · nothing new for \(synced)"
                               : d.ok == 1 ? "\(d.sessions ?? 0) sessions · synced \(synced)" : "offline: \(d.error ?? "")",
                               .caption, color: silent || offline ? .systemOrange : .secondaryLabelColor)
            [dot, icon, name, detail].forEach { chip.addSubview($0) }
            detail.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
            chip.toolTip = "\(d.name)\n\(detail.stringValue)"
            var trailing = chip.trailingAnchor
            if d.transport != "local" {
                let remove = ActionButton("", symbol: "minus.circle") { [weak self] in self?.confirmRemove(d) }
                remove.isBordered = false
                remove.contentTintColor = .secondaryLabelColor
                remove.toolTip = kept ? "Delete what the brain keeps from \(d.name)" : "Remove \(d.name) from your brain"
                remove.setAccessibilityLabel(kept ? "Delete what the brain keeps from \(d.name)" : "Remove \(d.name)")
                remove.setAccessibilityIdentifier("everywhere.deviceChip.\(d.name).remove")
                chip.addSubview(remove)
                NSLayoutConstraint.activate([
                    remove.trailingAnchor.constraint(equalTo: chip.trailingAnchor, constant: -8),
                    remove.centerYAnchor.constraint(equalTo: chip.centerYAnchor),
                    remove.widthAnchor.constraint(equalToConstant: 20),
                ])
                trailing = remove.leadingAnchor
                if !kept, silent, d.reconnect == true {
                    let again = ActionButton("Reconnect", symbol: "arrow.clockwise") { [weak self] in self?.reconnect(d) }
                    again.controlSize = .small
                    again.toolTip = "\(d.name) sends nothing. Get a command that connects it again"
                    again.setAccessibilityIdentifier("everywhere.deviceChip.\(d.name).reconnect")
                    chip.addSubview(again)
                    NSLayoutConstraint.activate([
                        again.trailingAnchor.constraint(equalTo: remove.leadingAnchor, constant: -6),
                        again.centerYAnchor.constraint(equalTo: chip.centerYAnchor),
                    ])
                    trailing = again.leadingAnchor
                }
                chip.onMenu = { [weak self] _ in
                    let m = NSMenu()
                    m.addItem(ClosureMenuItem(title: "Show Only \(d.name)") { self?.devicePopup.selectItem(withTitle: d.name); self?.queryChanged() })
                    if d.reconnect == true { m.addItem(ClosureMenuItem(title: "Reconnect \(d.name)…") { self?.reconnect(d) }) }
                    m.addItem(.separator())
                    m.addItem(ClosureMenuItem(title: "Remove \(d.name)…") { self?.confirmRemove(d) })
                    return m
                }
            }
            let hugName = name.trailingAnchor.constraint(equalTo: trailing, constant: -12)
            let hugDetail = detail.trailingAnchor.constraint(equalTo: trailing, constant: -12)
            hugName.priority = NSLayoutConstraint.Priority(249)
            hugDetail.priority = NSLayoutConstraint.Priority(249)
            icon.setContentHuggingPriority(.required, for: .horizontal)
            NSLayoutConstraint.activate([
                hugName, hugDetail,
                dot.leadingAnchor.constraint(equalTo: chip.leadingAnchor, constant: 10),
                dot.centerYAnchor.constraint(equalTo: chip.centerYAnchor),
                icon.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 8),
                icon.centerYAnchor.constraint(equalTo: chip.centerYAnchor),
                name.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 8),
                name.topAnchor.constraint(equalTo: chip.topAnchor, constant: 7),
                detail.leadingAnchor.constraint(equalTo: name.leadingAnchor),
                detail.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 1),
                name.trailingAnchor.constraint(lessThanOrEqualTo: trailing, constant: -12),
                detail.trailingAnchor.constraint(lessThanOrEqualTo: trailing, constant: -12),
                chip.heightAnchor.constraint(equalToConstant: 44),
                chip.widthAnchor.constraint(greaterThanOrEqualToConstant: 200),
                chip.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
            ])
            devicesRow.addArrangedSubview(chip)
        }
        if let selected, devicePopup.itemTitles.contains(selected) { devicePopup.selectItem(withTitle: selected) }
        let quiet = devices.filter { $0.ok == 1 && $0.silent == true }
        if quiet.isEmpty {
            silentNote.stringValue = ""
            silentNote.toolTip = nil
        } else {
            let names = quiet.map(\.name).joined(separator: ", ")
            let can = quiet.contains { $0.reconnect == true }
            silentNote.stringValue = "· \(names) sent nothing for 20+ min"
            silentNote.toolTip = "\(names) \(quiet.count == 1 ? "has" : "have") sent nothing for more than 20 minutes. "
                + "A computer that is off or asleep sends again when it wakes up."
                + (can ? " If it is on and still silent, choose Reconnect." : " If it is on and still silent, check that it is online.")
        }
        view.needsLayout = true
    }

    @objc private func queryChanged() {
        pending?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.runQuery() }
        pending = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
    }

    private func runQuery() {
        var q: [String: String] = ["limit": "200"]
        let text = search.stringValue.trimmingCharacters(in: .whitespaces)
        if !text.isEmpty { q["q"] = text }
        if devicePopup.indexOfSelectedItem > 0, let d = devicePopup.titleOfSelectedItem { q["device"] = d }
        if agentControl.selectedSegment == 1 { q["agent"] = "claude" }
        if agentControl.selectedSegment == 2 { q["agent"] = "codex" }
        if agentControl.selectedSegment == 3 { q["agent"] = "omp" }
        loadingSessions = true
        showLoading()
        querySeq += 1
        let seq = querySeq
        Backend.shared.get("api/brain/sessions", query: q, as: [BrainSession].self, timeout: Self.brainTimeout) { [weak self] list in
            guard let self, seq == self.querySeq else { return }
            self.loadingSessions = false
            defer { self.showLoading() }
            guard let list else {
                self.status.stringValue = Self.brainDown
                return
            }
            if list != self.results { self.results = list; self.render() } else { self.status.stringValue = self.summary }
            if EverywhereCache.isUnfiltered(q) {
                self.unfiltered = list
                self.saveCache()
            }
        }
    }

    private func saveCache() {
        guard devicesKnown, let unfiltered else { return }
        cache.save(devices: devices, sessions: unfiltered)
    }

    private func addDevice() {
        let sheet = AddDeviceController(taken: devices.map(\.name)) { [weak self] in
            self?.loadDevices()
            self?.runQuery()
        }
        presentAsSheet(sheet)
    }

    private func reconnect(_ d: BrainDevice) {
        let sheet = AddDeviceController(taken: [], reconnect: d.name) { [weak self] in
            self?.loadDevices()
            self?.runQuery()
        }
        presentAsSheet(sheet)
    }

    private func confirmRemove(_ d: BrainDevice) {
        guard let w = view.window, !removing.has(d.name) else { return }
        let n = d.sessions ?? 0
        let count = "\(n) session\(n == 1 ? "" : "s")"
        let a = NSAlert()
        a.alertStyle = .warning
        var box: NSButton?
        if d.removed == true {
            a.messageText = "Delete what the brain keeps from “\(d.name)”?"
            a.informativeText = "\(d.name) was removed earlier. The brain still has its \(count) and memory files; they are deleted."
            a.addButton(withTitle: "Delete")
        } else {
            a.messageText = "Remove “\(d.name)”?"
            a.informativeText = "\(d.name) stops sending at once and shows that it was removed; your other computers drop it right away. It can join again with a code from Add Computer."
                + (d.canKeep == false ? " Its \(count) and memory files are deleted from the brain." : "")
            if d.canKeep != false {
                let b = NSButton(checkboxWithTitle: "Also delete its \(count) and memory files from the brain", target: nil, action: nil)
                b.state = .on
                b.setAccessibilityIdentifier("everywhere.remove.deleteData")
                a.accessoryView = b
                box = b
            }
            a.addButton(withTitle: "Remove")
        }
        a.addButton(withTitle: "Cancel")
        a.buttons.first?.hasDestructiveAction = true
        a.buttons.first?.setAccessibilityIdentifier("everywhere.remove.confirm")
        a.buttons.last?.setAccessibilityIdentifier("everywhere.remove.cancel")
        a.beginSheetModal(for: w) { [weak self] r in
            if r == .alertFirstButtonReturn { self?.remove(d, keep: box?.state == .off) }
        }
    }

    private func remove(_ d: BrainDevice, keep: Bool) {
        guard removing.start(d.name) else { return }
        status.stringValue = "Removing \(d.name)…"
        var body: [String: Any] = ["name": d.name]
        if keep { body["keep"] = true }
        Backend.shared.send("deviceRemove", body, fail: { [weak self] message in
            self?.removing.end(d.name)
            guard let self, let w = self.view.window else { return }
            self.status.stringValue = "\(d.name) was not removed."
            let a = NSAlert()
            a.messageText = "“\(d.name)” was not removed"
            a.informativeText = message
            a.beginSheetModal(for: w)
        }, done: { [weak self] r in
            guard let self else { return }
            self.removing.end(d.name)
            if self.devicePopup.titleOfSelectedItem == d.name { self.devicePopup.selectItem(at: 0) }
            if let note = r["note"] as? String, let w = self.view.window {
                let a = NSAlert()
                a.messageText = "“\(d.name)” is disconnected"
                a.informativeText = note
                a.beginSheetModal(for: w)
            } else {
                let n = r["sessions"] as? Int ?? 0
                let count = "\(n) session\(n == 1 ? "" : "s")"
                Toast.show(keep ? "Removed \(d.name): its \(count) stay in the brain" : "Removed \(d.name): \(count) deleted from the brain")
            }
            self.loadDevices()
            self.runQuery()
        })
    }

    private func syncNow() {
        status.stringValue = "Syncing all devices…"
        Backend.shared.post("brain/sync") { [weak self] _ in
            self?.loadDevices()
            self?.runQuery()
        }
    }

    private var summary: String {
        let devicesHit = Set(results.map(\.device))
        return results.isEmpty ? "No session matches." :
            "\(results.count) session\(results.count == 1 ? "" : "s") on \(devicesHit.count) device\(devicesHit.count == 1 ? "" : "s")" + (results.count >= 200 ? " (first 200)" : "")
    }

    private func render() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        status.stringValue = summary
        var order: [String] = []
        var groups: [String: [BrainSession]] = [:]
        for s in results {
            let k = s.project ?? ""
            if groups[k] == nil { order.append(k) }
            groups[k, default: []].append(s)
        }
        for k in order {
            guard let items = groups[k] else { continue }
            let section = NSStackView()
            section.orientation = .vertical
            section.alignment = .leading
            section.spacing = Theme.Space.s
            section.translatesAutoresizingMaskIntoConstraints = false
            let devs = Array(Set(items.map(\.device))).sorted().joined(separator: " · ")
            let header = Theme.sectionHeader("\(items[0].projectName)   \(devs)")
            section.addArrangedSubview(header)
            for s in items { section.addArrangedSubview(row(s)) }
            for v in section.arrangedSubviews where v !== header { v.widthAnchor.constraint(equalTo: section.widthAnchor).isActive = true }
            stack.addArrangedSubview(section)
            section.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
    }

    private func row(_ s: BrainSession) -> NSView {
        let c = CardView()
        c.accessibleName = "\(s.device) \(s.agent) \(s.displayTitle)"
        c.setAccessibilityIdentifier("everywhere.result.\(s.device).\(s.sid8)")
        let deviceTag = Pill()
        deviceTag.set(text: s.device, color: s.device == localDevice ? Theme.green : .systemBlue)
        let agentTag = Pill()
        let agentColor: NSColor = s.agent == "codex" ? .systemPurple : s.agent == "omp" ? .systemOrange : Theme.accent
        agentTag.set(text: Agents.name(s.agent), color: agentColor)
        let title = label(s.displayTitle, .body, weight: .semibold)
        let when = label(s.mtime.map { ago($0 * 1000) } ?? "", .caption, color: .tertiaryLabelColor)
        when.setContentCompressionResistancePriority(.required, for: .horizontal)
        let you = label((s.last_prompt ?? "").isEmpty ? "" : "You: \(s.last_prompt ?? "")", .body, color: .secondaryLabelColor)
        let reply = label(s.last_reply ?? "", .body, color: .labelColor)
        let path = label(s.cwd ?? "", .caption, color: .tertiaryLabelColor)
        [deviceTag, agentTag, title, when, you, reply, path].forEach { c.addSubview($0) }

        let who = Agents.name(s.agent)
        let canOpen = s.device == localDevice && FileManager.default.fileExists(atPath: s.cwd ?? "")
        let action: NSView
        if canOpen {
            let open = ActionButton("Open Here", symbol: "play.fill") { Self.openLocal(s) }
            open.controlSize = .small
            open.setAccessibilityIdentifier("everywhere.result.\(s.device).\(s.sid8).open")
            action = open
            c.onClick = { Self.openLocal(s) }
        } else if s.device != localDevice, localDevice != nil {
            let hand = ActionButton("Continue on This Mac", symbol: "arrow.down.forward.and.arrow.up.backward") { [weak self] in
                self?.confirmHandoff(s)
            }
            hand.controlSize = .small
            hand.toolTip = "Copy the code from \(s.device) to this Mac and start \(who) here with a summary of the work"
            hand.setAccessibilityIdentifier("everywhere.result.\(s.device).\(s.sid8).handoff")
            action = hand
        } else {
            action = label("Folder not on this Mac", .caption, color: .tertiaryLabelColor)
        }
        c.addSubview(action)
        NSLayoutConstraint.activate([
            deviceTag.leadingAnchor.constraint(equalTo: c.leadingAnchor, constant: 12),
            deviceTag.topAnchor.constraint(equalTo: c.topAnchor, constant: 10),
            agentTag.leadingAnchor.constraint(equalTo: deviceTag.trailingAnchor, constant: 6),
            agentTag.centerYAnchor.constraint(equalTo: deviceTag.centerYAnchor),
            title.leadingAnchor.constraint(equalTo: agentTag.trailingAnchor, constant: 8),
            title.centerYAnchor.constraint(equalTo: deviceTag.centerYAnchor),
            title.trailingAnchor.constraint(lessThanOrEqualTo: when.leadingAnchor, constant: -8),
            when.trailingAnchor.constraint(equalTo: action.leadingAnchor, constant: -10),
            when.centerYAnchor.constraint(equalTo: deviceTag.centerYAnchor),
            action.trailingAnchor.constraint(equalTo: c.trailingAnchor, constant: -12),
            action.centerYAnchor.constraint(equalTo: deviceTag.centerYAnchor),
            you.leadingAnchor.constraint(equalTo: c.leadingAnchor, constant: 12),
            you.trailingAnchor.constraint(equalTo: c.trailingAnchor, constant: -12),
            you.topAnchor.constraint(equalTo: deviceTag.bottomAnchor, constant: 6),
            reply.leadingAnchor.constraint(equalTo: you.leadingAnchor),
            reply.trailingAnchor.constraint(equalTo: you.trailingAnchor),
            reply.topAnchor.constraint(equalTo: you.bottomAnchor, constant: 2),
            path.leadingAnchor.constraint(equalTo: you.leadingAnchor),
            path.trailingAnchor.constraint(equalTo: you.trailingAnchor),
            path.topAnchor.constraint(equalTo: reply.bottomAnchor, constant: 2),
            path.bottomAnchor.constraint(equalTo: c.bottomAnchor, constant: -10),
        ])
        return c
    }

    private func confirmHandoff(_ s: BrainSession) {
        let who = Agents.name(s.agent)
        let a = NSAlert()
        a.messageText = "Continue “\(s.displayTitle)” on this Mac?"
        a.informativeText = """
        The brain copies the code from \(s.device) (\(s.cwd ?? "")) to a new folder on this Mac, writes a summary of \
        what was done and what is left, and opens a \(who) session here with it. Nothing on \(s.device) changes.
        """
        a.addButton(withTitle: "Continue Here")
        a.addButton(withTitle: "Cancel")
        if a.runModal() != .alertFirstButtonReturn { return }
        startHandoff(s)
    }

    private func startHandoff(_ s: BrainSession) {
        status.stringValue = "Handing off from \(s.device): reading the session, copying the code, writing the summary…"
        Backend.shared.post("brain/handoff", ["device": s.device, "sid": s.sid]) { [weak self] r in
            guard let id = r["id"] as? String else { return }
            self?.pollHandoff(id, tries: 0)
        }
    }

    private func pollHandoff(_ id: String, tries: Int) {
        Backend.shared.get("api/brain/handoffs", query: ["limit": "20"], as: [BrainHandoff].self) { [weak self] list in
            guard let self else { return }
            let h = list?.first { $0.id == id }
            switch h?.status {
            case "ran":
                let res = (h?.result).flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                self.status.stringValue = "Handoff \(id) ready: \(h?.target_path ?? "")"
                if let sessionId = res?["panel_session"] as? String {
                    let who = Agents.name(res?["agent"] as? String ?? "claude")
                    Toast.show("Opened on this Mac. Approve the folder, then \(who) gets the summary.")
                    self.openWhenListed(sessionId, tries: 0)
                }
            case "failed", "run-failed":
                self.status.stringValue = "Handoff failed"
                let a = NSAlert()
                a.messageText = "Handoff failed"
                a.informativeText = String((h?.result ?? "").suffix(600))
                a.runModal()
            default:
                if tries > 150 { self.status.stringValue = "Handoff is taking long; check later."; return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.pollHandoff(id, tries: tries + 1) }
            }
        }
    }

    private func openWhenListed(_ id: String, tries: Int) {
        if Backend.shared.session(id) != nil || tries > 20 {
            AppDelegate.shared.window.show(.session(id))
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.openWhenListed(id, tries: tries + 1) }
    }

    static func openLocal(_ s: BrainSession) {
        if let open = Backend.shared.sessions.first(where: { $0.sid == s.sid }) {
            AppDelegate.shared.window.show(.session(open.id))
            return
        }
        var body: [String: Any] = ["folder": s.cwd ?? "", "sid": s.sid]
        if s.agent == "codex" || s.agent == "omp" { body["agent"] = s.agent }
        Backend.shared.post("new", body) { r in
            if let id = r["id"] as? String {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { AppDelegate.shared.window.show(.session(id)) }
            }
        }
    }
}
