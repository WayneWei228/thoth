import AppKit

enum ComposerModes {
    enum Kind: String, CaseIterable { case model, effort, permission }

    struct Option: Equatable {
        let key: String
        let name: String
        var note: String?
    }

    static let permissionModes = [
        Option(key: "auto", name: "Auto", note: "asks when unsure"),
        Option(key: "acceptEdits", name: "Edits", note: "edits, no asking"),
        Option(key: "plan", name: "Plan", note: "plan first"),
        Option(key: "bypassPermissions", name: "Yolo", note: "never asks"),
        Option(key: "default", name: "Default", note: "harness setting"),
    ]

    static let models = [
        Option(key: "claude-fable-5-2", name: "Fable 5.2"),
        Option(key: "claude-fable-5-1", name: "Fable 5.1", note: "1M context"),
        Option(key: "claude-fable-5", name: "Fable 5"),
        Option(key: "claude-opus-5-5", name: "Opus 5.5"),
        Option(key: "claude-opus-5", name: "Opus 5"),
        Option(key: "claude-sonnet-5-5", name: "Sonnet 5.5"),
        Option(key: "claude-haiku-5-5", name: "Haiku 5.5"),
    ]

    static let efforts = [
        Option(key: "low", name: "Low"), Option(key: "medium", name: "Medium"), Option(key: "high", name: "High"),
        Option(key: "xhigh", name: "xHigh"), Option(key: "max", name: "Max"),
    ]

    static func options(_ kind: Kind) -> [Option] {
        switch kind {
        case .permission: return permissionModes
        case .model: return models
        case .effort: return efforts
        }
    }

    static func option(_ kind: Kind, key: String?) -> Option? {
        guard let key else { return nil }
        return options(kind).first { $0.key == key }
    }

    static func command(_ kind: Kind, key: String) -> String? {
        guard option(kind, key: key) != nil else { return nil }
        switch kind {
        case .permission: return nil
        case .model: return "/model \(key)"
        case .effort: return "/effort \(key)"
        }
    }

    static func title(_ kind: Kind) -> String {
        switch kind {
        case .permission: return "Mode"
        case .model: return "Model"
        case .effort: return "Effort"
        }
    }

    static func offered(_ s: Session) -> Bool { s.agentId == "claude" && s.running && !s.isOffline && !s.isPending }

    struct State: Equatable {
        private var picks: [Kind: String] = [:]

        func key(_ kind: Kind) -> String? { picks[kind] }
        mutating func set(_ kind: Kind, _ key: String?) { picks[kind] = key }
        func label(_ kind: Kind) -> String { ComposerModes.option(kind, key: picks[kind])?.name ?? ComposerModes.title(kind) }

        mutating func apply(_ reply: [String: Any]) {
            if let m = reply["mode"] as? String, ComposerModes.option(.permission, key: m) != nil { picks[.permission] = m }
            if let e = reply["effort"] as? String, ComposerModes.option(.effort, key: e) != nil { picks[.effort] = e }
        }
    }

    static var memory: [String: State] = [:]
}

final class ComposerModeBar: NSStackView {
    private var sessionId: String?
    private var state = ComposerModes.State()
    private let modelButton = ComposerModeBar.chip()
    private let modeButton = ComposerModeBar.chip()
    private weak var openMenu: NSMenu?

    private static func chip() -> NSButton {
        let b = NSButton(title: "", target: nil, action: nil)
        b.isBordered = false
        b.wantsLayer = true
        b.layer?.cornerRadius = 7
        b.layer?.borderWidth = 1
        b.imagePosition = .imageTrailing
        b.image = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: nil)?.withSymbolConfiguration(.init(pointSize: 8, weight: .semibold))
        b.contentTintColor = .secondaryLabelColor
        b.translatesAutoresizingMaskIntoConstraints = false
        b.heightAnchor.constraint(equalToConstant: 24).isActive = true
        return b
    }

    init() {
        super.init(frame: .zero)
        orientation = .horizontal
        spacing = 6
        alignment = .centerY
        translatesAutoresizingMaskIntoConstraints = false
        setAccessibilityIdentifier("detail.modes")
        modelButton.target = self
        modelButton.action = #selector(openModel)
        modelButton.toolTip = "Model and thinking effort of this session"
        modelButton.setAccessibilityIdentifier("detail.modes.model")
        modeButton.target = self
        modeButton.action = #selector(openMode)
        modeButton.toolTip = "Permission mode of this session"
        modeButton.setAccessibilityIdentifier("detail.modes.permission")
        addArrangedSubview(modelButton)
        addArrangedSubview(modeButton)
        paint()
    }
    required init(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() { paint() }

    func show(_ s: Session) {
        guard s.id != sessionId else { return }
        sessionId = s.id
        state = ComposerModes.memory[s.id] ?? ComposerModes.State()
        paint()
        let id = s.id
        Backend.shared.send("permissionMode", ["id": id], fail: { _ in }) { [weak self] reply in self?.took(reply, for: id) }
    }

    private func took(_ reply: [String: Any], for id: String) {
        var s = ComposerModes.memory[id] ?? ComposerModes.State()
        s.apply(reply)
        ComposerModes.memory[id] = s
        if id == sessionId { state = s; paint() }
    }

    private func paint() {
        let font = Theme.font(.caption, .medium)
        let title = NSMutableAttributedString(string: "  " + state.label(.model), attributes: [.font: font, .foregroundColor: NSColor.labelColor])
        if state.key(.effort) != nil {
            title.append(NSAttributedString(string: " " + state.label(.effort), attributes: [.font: Theme.font(.caption), .foregroundColor: NSColor.secondaryLabelColor]))
        }
        title.append(NSAttributedString(string: " ", attributes: [.font: font]))
        modelButton.attributedTitle = title
        modelButton.setAccessibilityValue(state.label(.model) + " " + state.label(.effort))
        modeButton.attributedTitle = NSAttributedString(string: "  " + state.label(.permission) + " ", attributes: [.font: font, .foregroundColor: NSColor.labelColor])
        modeButton.setAccessibilityValue(state.label(.permission))
        effectiveAppearance.performAsCurrentDrawingAppearance {
            for b in [modelButton, modeButton] {
                b.layer?.borderColor = NSColor.separatorColor.cgColor
                b.layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
            }
        }
    }

    private func header(_ text: String) -> NSMenuItem {
        let item = NSMenuItem(title: text, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func items(_ kind: ComposerModes.Kind, into menu: NSMenu) {
        for o in ComposerModes.options(kind) {
            let item = ClosureMenuItem(title: o.note.map { "\(o.name) — \($0)" } ?? o.name) { [weak self] in self?.pick(kind, o.key) }
            item.state = state.key(kind) == o.key ? .on : .off
            menu.addItem(item)
        }
    }

    @objc private func openModel() {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(header("Model"))
        items(.model, into: menu)
        menu.addItem(.separator())
        menu.addItem(header("Thinking effort"))
        let levels = ComposerModes.efforts
        let seg = NSSegmentedControl(labels: levels.map(\.name), trackingMode: .selectOne, target: self, action: #selector(effortPicked(_:)))
        seg.controlSize = .small
        seg.selectedSegment = levels.firstIndex { $0.key == state.key(.effort) } ?? -1
        seg.setAccessibilityIdentifier("detail.modes.effort")
        seg.translatesAutoresizingMaskIntoConstraints = false
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: seg.intrinsicContentSize.width + 28, height: 30))
        holder.addSubview(seg)
        NSLayoutConstraint.activate([seg.centerXAnchor.constraint(equalTo: holder.centerXAnchor), seg.centerYAnchor.constraint(equalTo: holder.centerYAnchor)])
        let row = NSMenuItem()
        row.view = holder
        menu.addItem(row)
        openMenu = menu
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: modelButton.bounds.height + 4), in: modelButton)
    }

    @objc private func effortPicked(_ sender: NSSegmentedControl) {
        let levels = ComposerModes.efforts
        guard levels.indices.contains(sender.selectedSegment) else { return }
        openMenu?.cancelTracking()
        pick(.effort, levels[sender.selectedSegment].key)
    }

    @objc private func openMode() {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(header("Permission mode"))
        items(.permission, into: menu)
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: modeButton.bounds.height + 4), in: modeButton)
    }

    private func pick(_ kind: ComposerModes.Kind, _ key: String) {
        guard let id = sessionId else { return }
        let before = state
        state.set(kind, key)
        ComposerModes.memory[id] = state
        paint()
        let failed: (String) -> Void = { [weak self] message in
            ComposerModes.memory[id] = before
            if self?.sessionId == id { self?.state = before; self?.paint() }
            Toast.error(message)
        }
        if let text = ComposerModes.command(kind, key: key) {
            Backend.shared.send("send", ["id": id, "text": text, "attachments": [String]()], fail: failed, done: nil)
        } else {
            Backend.shared.send("permissionMode", ["id": id, "mode": key], fail: failed) { [weak self] reply in self?.took(reply, for: id) }
        }
    }
}
