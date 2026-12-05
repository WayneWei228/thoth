import AppKit

enum Closing {
    static let undoSeconds: TimeInterval = 5

    private static var hold = CloseHold()
    private static var undoPage: String?
    private static var work: DispatchWorkItem?

    static func question(_ list: [Session], many: Bool) -> (title: String, text: String, button: String)? {
        closeQuestion(list.map { CloseItem(name: $0.name, state: $0.sessionState) }, many: many)
    }

    @discardableResult
    static func request(_ list: [Session], many: Bool = false) -> Bool {
        guard !list.isEmpty else { return false }
        if list.count == 1, let one = list.first, one.isPending {
            Backend.shared.post("close", ["id": one.id])
            AppDelegate.shared.window.sessionClosed(one.id)
            return true
        }
        if let q = question(list, many: many), !confirm(q) { return false }
        flush()
        let ids = list.map(\.id)
        if case .session(let open) = AppDelegate.shared.window.page, ids.contains(open) { undoPage = open } else { undoPage = nil }
        hold.start(ids)
        for id in ids { AppDelegate.shared.window.sessionClosed(id) }
        Backend.shared.refilter()
        UndoBar.show(undoText(list)) { undo() }
        let w = DispatchWorkItem { flush() }
        work = w
        DispatchQueue.main.asyncAfter(deadline: .now() + undoSeconds, execute: w)
        return true
    }

    static func undoText(_ list: [Session]) -> String {
        list.count == 1 ? "Closed “\(list[0].name)”" : "Closed \(list.count) sessions"
    }

    static func hides(_ id: String) -> Bool { hold.hides(id) }

    static func seen(_ ids: [String]) { hold.seen(ids) }

    private static func confirm(_ q: (title: String, text: String, button: String)) -> Bool {
        let a = NSAlert()
        a.messageText = q.title
        a.addButton(withTitle: "Cancel")
        let close = a.addButton(withTitle: q.button)
        close.hasDestructiveAction = true
        if q.text.split(separator: "\n").count > 12 {
            let scroll = NSTextView.scrollableTextView()
            scroll.frame = NSRect(x: 0, y: 0, width: 320, height: 220)
            scroll.hasVerticalScroller = true
            if let tv = scroll.documentView as? NSTextView {
                tv.string = q.text
                tv.isEditable = false
                tv.font = Theme.font(.caption)
                tv.textColor = .labelColor
                tv.drawsBackground = false
            }
            scroll.drawsBackground = false
            a.accessoryView = scroll
        } else {
            a.informativeText = q.text
        }
        return a.runModal() == .alertSecondButtonReturn
    }

    static func undo() {
        guard hold.active else { return }
        work?.cancel()
        hold.undo()
        UndoBar.hide()
        Backend.shared.refilter()
        if let p = undoPage, AppDelegate.shared.window.page == .sessions { AppDelegate.shared.window.show(.session(p)) }
    }

    static func flush(done: (() -> Void)? = nil) {
        work?.cancel()
        guard hold.active else { done?(); return }
        UndoBar.hide()
        let ids = hold.flush()
        guard !ids.isEmpty else { Backend.shared.refilter(); done?(); return }
        var left = ids.count
        for id in ids {
            Backend.shared.send("close", ["id": id], fail: { msg in
                if hold.failed(id) { Backend.shared.refilter() }
                Toast.error(msg)
                left -= 1; if left == 0 { done?() }
            }) { _ in
                left -= 1; if left == 0 { done?() }
            }
        }
        Backend.shared.refilter()
    }

    static var quitNow: Bool { hold.quitNow }
}

struct CloseItem {
    let name: String
    let state: SessionState
    var busy: Bool { state == .working || state == .needs }
    var why: String { state == .working ? "still working" : "waiting for your answer" }
}

func closeQuestion(_ list: [CloseItem], many: Bool) -> (title: String, text: String, button: String)? {
    guard let one = list.first else { return nil }
    if !many && list.count == 1 {
        guard one.busy else { return nil }
        return ("Close “\(one.name)”?",
                "It is \(one.why). Closing stops it. The conversation is saved: you can resume it later from New Session.",
                "Close Session")
    }
    let n = list.count
    let lines = list.map { $0.busy ? "• \($0.name) (\($0.why))" : "• \($0.name)" }
    return (n == 1 ? "Close 1 session?" : "Close \(n) sessions?",
            lines.joined(separator: "\n") + "\n\nEach conversation is saved: you can resume it later from New Session.",
            n == 1 ? "Close Session" : "Close \(n) Sessions")
}

struct CloseHold {
    private(set) var held: [String] = []
    private(set) var sent: Set<String> = []
    private var listed: Set<String>?

    var active: Bool { !held.isEmpty }
    var toSend: [String] { listed.map { l in held.filter { l.contains($0) } } ?? held }
    var quitNow: Bool { toSend.isEmpty }
    func hides(_ id: String) -> Bool { held.contains(id) || sent.contains(id) }

    mutating func start(_ ids: [String]) { held = ids }
    mutating func undo() { held = [] }

    mutating func flush() -> [String] {
        let ids = toSend
        held = []
        sent.formUnion(ids)
        return ids
    }

    mutating func seen(_ ids: [String]) {
        let l = Set(ids)
        listed = l
        sent.formIntersection(l)
    }

    mutating func failed(_ id: String) -> Bool { sent.remove(id) != nil }
}

enum UndoBar {
    private static var view: NSView?

    static func show(_ text: String, undo: @escaping () -> Void) {
        hide()
        guard let content = AppDelegate.shared.window.window?.contentView else { return }
        let box = NSView()
        box.wantsLayer = true
        box.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.85).cgColor
        box.layer?.cornerRadius = 8
        box.setAccessibilityElement(true)
        box.setAccessibilityRole(.group)
        box.setAccessibilityLabel(text)
        box.setAccessibilityIdentifier("main.undoBar")
        let label = NSTextField(wrappingLabelWithString: text)
        label.font = Theme.font(.body, .medium)
        label.textColor = .white
        label.maximumNumberOfLines = 0
        let button = ActionButton("Undo", handler: undo)
        button.setAccessibilityIdentifier("main.undoBar.undo")
        for v in [label, button] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; box.addSubview(v) }
        box.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(box)
        NSLayoutConstraint.activate([
            box.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            box.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -64),
            box.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, multiplier: 0.8),
            box.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
            label.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 14),
            label.topAnchor.constraint(equalTo: box.topAnchor, constant: 8),
            label.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -8),
            button.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 12),
            button.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -8),
            button.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        ])
        button.setContentCompressionResistancePriority(.required, for: .horizontal)
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view = box
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: "\(text). Undo is available for \(Int(Closing.undoSeconds)) seconds.",
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }

    static func hide() {
        view?.removeFromSuperview()
        view = nil
    }
}
