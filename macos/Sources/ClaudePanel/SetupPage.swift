import AppKit

struct SetupInfo: Decodable, Equatable {
    let state: String
    let address: String
    let device: String
    let digits: String
    let command: String
    let problem: String
}

enum SetupBlock: Equatable {
    case address, addComputer, waiting, join, change
}

enum SetupWaitAction: String, CaseIterable {
    case check = "setupJoinCheck"
    case cancel = "setupJoinCancel"

    var title: String { self == .check ? "Check Now" : "Cancel Request" }
    var busyTitle: String { self == .check ? "Checking…" : "Cancelling…" }
    var failTitle: String { self == .check ? "Joining did not work" : "The request was not cancelled" }
}

extension SetupInfo {
    var blocks: [SetupBlock] {
        switch state {
        case "joined": return [.address, .addComputer, .change]
        case "asking": return [.waiting, .change]
        default: return [.join, .change]
        }
    }

    var host: String {
        guard let u = URL(string: address), let h = u.host else { return address }
        return u.port.map { "\(h):\($0)" } ?? h
    }
}

final class SetupPageController: NSViewController, NSTextFieldDelegate {
    private let host = SetupWebHost()
    private let stack = NSStackView()
    private let scroll = NSScrollView()
    private let web = NSView()
    private let webProblem = label("", .body, color: .secondaryLabelColor, lines: 0)
    private let field = NSTextField()
    private lazy var joinButton = ActionButton("Join", prominent: true) { [weak self] in self?.join() }
    private let joinNote = label("", .body, color: .secondaryLabelColor, lines: 0)
    private var settings: SettingsInfo?
    private var shown: SetupInfo?
    private var timer: Timer?
    private var busy = false
    private(set) var waitButtons: [SetupWaitAction: NSButton] = [:]
    private(set) var waitRunning: SetupWaitAction?
    private var fetching = false
    private var fetchAgain = false

    override func loadView() {
        let root = NSView()
        let title = label("Setup", .title, weight: .semibold)
        title.setAccessibilityIdentifier("setupPage.title")
        let sub = label("Connect this computer to your brain, and add your other computers.", .body, color: .secondaryLabelColor)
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
        web.translatesAutoresizingMaskIntoConstraints = false
        web.isHidden = true
        [title, sub, scroll, web].forEach { root.addSubview($0) }
        NSLayoutConstraint.activate([
            title.topAnchor.constraint(equalTo: root.topAnchor, constant: 44),
            title.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 32),
            sub.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 4),
            sub.leadingAnchor.constraint(equalTo: title.leadingAnchor),
            sub.trailingAnchor.constraint(lessThanOrEqualTo: root.trailingAnchor, constant: -32),
            scroll.topAnchor.constraint(equalTo: sub.bottomAnchor, constant: 18),
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            web.topAnchor.constraint(equalTo: sub.bottomAnchor, constant: 12),
            web.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            doc.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            doc.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            stack.topAnchor.constraint(equalTo: doc.topAnchor, constant: 6),
            stack.leadingAnchor.constraint(equalTo: doc.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: doc.trailingAnchor, constant: -32),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 640),
            stack.bottomAnchor.constraint(equalTo: doc.bottomAnchor, constant: -32),
        ])
        let wide = stack.widthAnchor.constraint(equalTo: doc.widthAnchor, constant: -64)
        wide.priority = .belowPageFill
        wide.isActive = true
        buildWeb()
        field.placeholderString = "https://brain.example.com, or the command from Add Computer"
        field.setAccessibilityIdentifier("setupPage.join.field")
        field.translatesAutoresizingMaskIntoConstraints = false
        field.delegate = self
        field.target = self
        field.action = #selector(fieldEnter)
        joinButton.setAccessibilityIdentifier("setupPage.join")
        joinNote.setAccessibilityIdentifier("setupPage.join.note")
        joinNote.isHidden = true
        stack.addArrangedSubview(label("Loading…", .body, color: .secondaryLabelColor))
        view = root
    }

    private func buildWeb() {
        let back = ActionButton("Setup", symbol: "chevron.left") { [weak self] in self?.showNative() }
        back.setAccessibilityIdentifier("setupPage.back")
        let page = host.web
        page.translatesAutoresizingMaskIntoConstraints = false
        webProblem.isHidden = true
        [back, page, webProblem].forEach { web.addSubview($0) }
        NSLayoutConstraint.activate([
            back.topAnchor.constraint(equalTo: web.topAnchor),
            back.leadingAnchor.constraint(equalTo: web.leadingAnchor, constant: 24),
            page.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 8),
            page.leadingAnchor.constraint(equalTo: web.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: web.trailingAnchor),
            page.bottomAnchor.constraint(equalTo: web.bottomAnchor),
            webProblem.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 16),
            webProblem.leadingAnchor.constraint(equalTo: web.leadingAnchor, constant: 32),
            webProblem.trailingAnchor.constraint(equalTo: web.trailingAnchor, constant: -32),
        ])
        host.onDone = { [weak self] in self?.showNative() }
        host.onFail = { [weak self] error in
            self?.webProblem.stringValue = "The brain setup did not load: \(error.localizedDescription)"
            self?.webProblem.isHidden = false
            self?.host.web.isHidden = true
        }
    }

    func load() {
        _ = view
        showNative()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] t in
            guard let self, self.view.window != nil, AppDelegate.shared?.window?.page == .setup else { t.invalidate(); return }
            if self.web.isHidden, self.shown?.state == "asking" { self.fetch() }
        }
    }

    func openBrainSetup() {
        _ = view
        scroll.isHidden = true
        web.isHidden = false
        webProblem.isHidden = true
        host.web.isHidden = false
        host.load()
    }

    private func showNative() {
        web.isHidden = true
        scroll.isHidden = false
        shown = nil
        fetch()
    }

    override func viewDidDisappear() {
        super.viewDidDisappear()
        timer?.invalidate()
        timer = nil
    }

    deinit { timer?.invalidate() }

    private func fetch() {
        guard !fetching else { fetchAgain = true; return }
        fetching = true
        Backend.shared.get("api/settings", as: SettingsInfo.self) { [weak self] v in
            guard let self else { return }
            self.fetching = false
            if self.fetchAgain { self.fetchAgain = false; self.fetch() }
            guard let v else { return }
            self.settings = v
            guard let s = v.setup, s != self.shown else { return }
            self.shown = s
            self.render(s)
        }
    }

    func render(_ s: SetupInfo) {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        waitButtons = [:]
        for b in s.blocks {
            let c: CardView
            switch b {
            case .address: c = addressCard(s)
            case .addComputer: c = addComputerCard(s)
            case .waiting: c = waitingCard(s)
            case .join: c = joinCard(s)
            case .change: c = changeCard(s)
            }
            stack.addArrangedSubview(c)
            c.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
    }

    private func card(_ views: [NSView], wide: [NSView] = []) -> CardView {
        let c = CardView()
        let inner = NSStackView(views: views)
        inner.orientation = .vertical
        inner.alignment = .leading
        inner.spacing = Theme.Space.s
        inner.translatesAutoresizingMaskIntoConstraints = false
        c.addSubview(inner)
        NSLayoutConstraint.activate([
            inner.topAnchor.constraint(equalTo: c.topAnchor, constant: 14),
            inner.leadingAnchor.constraint(equalTo: c.leadingAnchor, constant: 16),
            inner.trailingAnchor.constraint(equalTo: c.trailingAnchor, constant: -16),
            inner.bottomAnchor.constraint(equalTo: c.bottomAnchor, constant: -14),
        ])
        for v in views where v is WrappingLabel || wide.contains(v) { v.widthAnchor.constraint(equalTo: inner.widthAnchor).isActive = true }
        return c
    }

    private func title(_ t: String) -> NSTextField { label(t, .headline, weight: .semibold) }
    private func note(_ t: String) -> NSTextField { label(t, .body, color: .secondaryLabelColor, lines: 0) }

    private func mono(_ t: String, size: CGFloat = 13) -> NSTextField {
        let l = WrappingLabel(wrappingLabelWithString: t)
        l.font = .monospacedSystemFont(ofSize: size, weight: .medium)
        l.isSelectable = true
        l.translatesAutoresizingMaskIntoConstraints = false
        return l
    }

    private func row(_ views: [NSView]) -> NSStackView {
        let r = NSStackView(views: views)
        r.spacing = Theme.Space.s
        r.alignment = .centerY
        return r
    }

    private func button(_ t: String, prominent: Bool = false, _ go: @escaping () -> Void) -> ActionButton {
        ActionButton(t, prominent: prominent, handler: go)
    }

    private func tagged<V: NSView>(_ v: V, _ set: (V) -> Void) -> V {
        set(v)
        return v
    }

    private func addressCard(_ s: SetupInfo) -> CardView {
        var views: [NSView] = [title("This computer is in a brain"), tagged(mono(s.address, size: 15)) { $0.setAccessibilityIdentifier("setupPage.address.value") }]
        if !s.device.isEmpty { views.append(note("It joined as “\(s.device)”.")) }
        if !s.problem.isEmpty { views.append(label(s.problem, .body, color: .systemRed, lines: 0)) }
        views.append(row([tagged(button("Copy Address", prominent: true) { [weak self] in self?.copy(s.address) }) { $0.setAccessibilityIdentifier("setupPage.address.copy") }]))
        return tagged(card(views)) { $0.setAccessibilityIdentifier("setupPage.address") }
    }

    private func addComputerCard(_ s: SetupInfo) -> CardView {
        var views: [NSView] = [title("Add another computer"),
                               note("Run this on the other computer. Then approve it in the sidebar here, if both show the same 6 digits.")]
        var buttons: [NSView] = []
        if !s.command.isEmpty {
            views.append(tagged(mono(s.command)) { $0.setAccessibilityIdentifier("setupPage.addComputer.command") })
            buttons.append(tagged(button("Copy Command") { [weak self] in self?.copy(s.command) }) { $0.setAccessibilityIdentifier("setupPage.addComputer.copy") })
        }
        views.append(note("Thoth not installed there yet? Add Computer gives one command that installs it and joins at once."))
        buttons.append(tagged(button("Add Computer…") { [weak self] in self?.addComputer() }) { $0.setAccessibilityIdentifier("setupPage.addComputer.add") })
        views.append(row(buttons))
        return tagged(card(views)) { $0.setAccessibilityIdentifier("setupPage.addComputer") }
    }

    private func waitButton(_ action: SetupWaitAction) -> NSButton {
        let b = ActionButton(action == waitRunning ? action.busyTitle : action.title) { [weak self] in self?.run(action) }
        b.isEnabled = waitRunning == nil
        switch action {
        case .check: b.setAccessibilityIdentifier("setupPage.waiting.check")
        case .cancel: b.setAccessibilityIdentifier("setupPage.waiting.cancel")
        }
        waitButtons[action] = b
        return b
    }

    private func waitingCard(_ s: SetupInfo) -> CardView {
        let spin = NSProgressIndicator()
        spin.style = .spinning
        spin.controlSize = .small
        spin.startAnimation(nil)
        let who = s.device.isEmpty ? "this computer" : "“\(s.device)”"
        var views: [NSView] = [row([spin, title("Waiting for approval")]), note("This computer asked \(s.host) to let \(who) join.")]
        if !s.digits.isEmpty {
            let d = label(s.digits, .display, weight: .semibold)
            d.font = .monospacedDigitSystemFont(ofSize: 34, weight: .semibold)
            d.setAccessibilityIdentifier("setupPage.waiting.digits")
            views.append(d)
            views.append(note("On one of your other computers, choose Approve in the sidebar if it shows these digits."))
        } else {
            views.append(note("On one of your other computers, choose Approve in the sidebar."))
        }
        views.append(row(SetupWaitAction.allCases.map(waitButton)))
        return tagged(card(views)) { $0.setAccessibilityIdentifier("setupPage.waiting") }
    }

    private func joinCard(_ s: SetupInfo) -> CardView {
        let r = row([field, joinButton])
        r.translatesAutoresizingMaskIntoConstraints = false
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        joinButton.setContentHuggingPriority(.required, for: .horizontal)
        let views: [NSView] = [title("Join a brain"),
                               note("Paste the brain address. Or paste the whole command from Add Computer on another computer."),
                               r, joinNote]
        if !busy, !s.problem.isEmpty { say(s.problem, problem: true) }
        return tagged(card(views, wide: [r])) { $0.setAccessibilityIdentifier("setupPage.joinCard") }
    }

    private func changeCard(_ s: SetupInfo) -> CardView {
        let first = s.state == "none"
        let t = first ? "No brain yet?" : "Change the brain"
        let n = first ? "Create your own cloud brain, or use one of your computers as the brain."
                      : "Move this computer to another brain, or create a new one."
        let b = tagged(button(first ? "Create a Brain…" : "Open Brain Setup…") { [weak self] in self?.openBrainSetup() }) { $0.setAccessibilityIdentifier("setupPage.change.open") }
        return tagged(card([title(t), note(n), row([b])])) { $0.setAccessibilityIdentifier("setupPage.change") }
    }

    @objc private func fieldEnter() { join() }

    private func join() {
        let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !text.isEmpty else { return }
        busy = true
        joinButton.isEnabled = false
        field.isEnabled = false
        say("Asking the brain…", problem: false)
        Backend.shared.send("setupJoin", ["text": text], fail: { [weak self] message in
            self?.joinDone()
            self?.say(message, problem: true)
        }) { [weak self] _ in
            self?.joinDone()
            self?.field.stringValue = ""
            self?.joinNote.isHidden = true
            self?.shown = nil
            self?.fetch()
        }
    }

    private func joinDone() {
        busy = false
        joinButton.isEnabled = true
        field.isEnabled = true
    }

    private func say(_ text: String, problem: Bool) {
        joinNote.stringValue = text
        joinNote.textColor = problem ? .systemRed : .secondaryLabelColor
        joinNote.isHidden = false
    }

    func waitRuns(_ running: SetupWaitAction?) {
        waitRunning = running
        for (action, b) in waitButtons {
            b.isEnabled = running == nil
            b.title = action == running ? action.busyTitle : action.title
        }
    }

    private func run(_ action: SetupWaitAction) {
        guard waitRunning == nil else { return }
        waitRuns(action)
        Backend.shared.send(action.rawValue, [:], fail: { [weak self] message in
            self?.waitRuns(nil)
            guard let w = self?.view.window else { return }
            let a = NSAlert()
            a.messageText = action.failTitle
            a.informativeText = message
            a.beginSheetModal(for: w)
        }) { [weak self] _ in
            self?.waitRuns(nil)
            self?.shown = nil
            self?.fetch()
        }
    }

    private func addComputer() {
        let names = settings?.computers.map(\.name) ?? []
        presentAsSheet(AddDeviceController(taken: names) { [weak self] in self?.shown = nil; self?.fetch() })
    }

    private func copy(_ text: String) {
        let pb = Instance.pasteboard
        pb.clearContents()
        pb.setString(text, forType: .string)
        Toast.show("Copied")
    }
}
