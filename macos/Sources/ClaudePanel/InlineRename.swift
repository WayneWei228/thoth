import AppKit

enum InlineRename {
    enum Action: Equatable { case commit, cancel, passThrough }

    static func nameToCommit(draft: String, current: String) -> String? {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != current else { return nil }
        return trimmed
    }

    static func action(for selector: Selector) -> Action {
        switch selector {
        case #selector(NSResponder.insertNewline(_:)): return .commit
        case #selector(NSResponder.cancelOperation(_:)): return .cancel
        default: return .passThrough
        }
    }

    static func allowed(_ s: Session) -> Bool { !s.isPending }

    static func send(_ s: Session, _ name: String, failed: @escaping () -> Void) {
        let kept = SessionMenu.keptName(name)
        let note = kept == name ? "Renamed to “\(name)”" : "Renamed to “\(kept)”: names keep \(SessionMenu.maxName) characters"
        Backend.shared.send("rename", ["id": s.id, "name": name], fail: { msg in
            failed()
            Toast.error(msg)
        }) { _ in Toast.show(note) }
    }
}

final class InlineRenameField: NSTextField {
    let sessionId: String
    let original: String

    init(_ s: Session) {
        sessionId = s.id
        original = s.name
        super.init(frame: .zero)
        stringValue = s.name
        font = Theme.font(.body, .medium)
        isBordered = false
        drawsBackground = false
        focusRingType = .none
        usesSingleLineMode = true
        cell?.usesSingleLineMode = true
        lineBreakMode = .byTruncatingTail
        placeholderString = "Session name"
        translatesAutoresizingMaskIntoConstraints = false
        setAccessibilityLabel("Rename session")
        setAccessibilityIdentifier("sidebar.renameField")
    }
    required init?(coder: NSCoder) { fatalError() }
}
