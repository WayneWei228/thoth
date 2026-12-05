import AppKit

final class ChoiceBar: NSView {
    static let fraction: CGFloat = 0.6

    private let onChoose: (Int) -> Void
    private let questionLabel = label("", .body, weight: .semibold, lines: 0)
    private let rowsStack = NSStackView()
    private let scroll = NSScrollView()
    private let document = FlippedView()
    private var key = ""
    private(set) var rows: [ChoiceRow] = []

    var questionText: String { questionLabel.stringValue }
    var contentHeight: CGFloat { document.frame.height }
    var visibleHeight: CGFloat { scroll.contentView.bounds.height }

    init(onChoose: @escaping (Int) -> Void) {
        self.onChoose = onChoose
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        wantsLayer = true
        layer?.backgroundColor = Theme.red.withAlphaComponent(0.12).cgColor
        setAccessibilityIdentifier("detail.choiceBar")

        let bell = NSImageView(image: Theme.icon("exclamationmark.circle.fill", nil) ?? NSImage())
        bell.contentTintColor = Theme.red
        bell.translatesAutoresizingMaskIntoConstraints = false
        questionLabel.setAccessibilityIdentifier("detail.choiceQuestion")
        questionLabel.isSelectable = true
        questionLabel.setContentCompressionResistancePriority(.required, for: .vertical)
        rowsStack.orientation = .vertical
        rowsStack.alignment = .leading
        rowsStack.spacing = 5
        rowsStack.translatesAutoresizingMaskIntoConstraints = false
        document.translatesAutoresizingMaskIntoConstraints = false
        [questionLabel, rowsStack].forEach { document.addSubview($0) }
        scroll.documentView = document
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.setAccessibilityIdentifier("detail.choiceScroll")
        [bell, scroll].forEach { addSubview($0) }

        let hug = scroll.heightAnchor.constraint(equalTo: document.heightAnchor)
        hug.priority = NSLayoutConstraint.Priority(450)
        NSLayoutConstraint.activate([
            bell.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 20),
            bell.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            scroll.leadingAnchor.constraint(equalTo: bell.trailingAnchor, constant: 8),
            scroll.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            scroll.topAnchor.constraint(equalTo: topAnchor, constant: 11),
            scroll.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
            hug,
            document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            questionLabel.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            questionLabel.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -8),
            questionLabel.topAnchor.constraint(equalTo: document.topAnchor),
            rowsStack.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            rowsStack.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -8),
            rowsStack.topAnchor.constraint(equalTo: questionLabel.bottomAnchor, constant: 8),
            rowsStack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
        ])
        setContentHuggingPriority(.required, for: .vertical)
    }
    required init?(coder: NSCoder) { fatalError() }

    func cap(to page: NSView) {
        heightAnchor.constraint(lessThanOrEqualTo: page.heightAnchor, multiplier: Self.fraction).isActive = true
    }

    static func shows(needs: Bool, options: [Choice], chatMode: Bool, offline: Bool) -> Bool {
        needs && !options.isEmpty && chatMode && !offline
    }

    static func key(needs: Bool, question: String, options: [Choice]) -> String {
        guard needs, !options.isEmpty else { return "" }
        return ([question] + options.map { "\($0.n)\u{1F}\($0.label)" }).joined(separator: "\u{1E}")
    }

    func show(question: String, options: [Choice], agent: String) {
        let k = Self.key(needs: true, question: question, options: options)
        guard k != key else { return }
        key = k
        questionLabel.stringValue = question.isEmpty ? "\(agent) needs your decision" : question
        rows.forEach { $0.removeFromSuperview() }
        rows = options.map { o in
            let r = ChoiceRow(text: "\(o.n).  \(o.label)") { [weak self] in self?.onChoose(o.n) }
            if o.label.lowercased().hasPrefix("yes") { r.tint = Theme.green }
            r.setAccessibilityIdentifier("detail.choice.\(o.n)")
            return r
        }
        for r in rows {
            rowsStack.addArrangedSubview(r)
            r.widthAnchor.constraint(equalTo: rowsStack.widthAnchor).isActive = true
        }
        scroll.contentView.scroll(to: .zero)
    }

    func scrollToEnd() {
        scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, document.frame.height - scroll.contentView.bounds.height)))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    func clear() { key = "" }
}

final class ChoiceRow: CardView {
    let label: NSTextField
    var text: String { label.stringValue }

    init(text: String, onClick: @escaping () -> Void) {
        label = ClaudePanel.label(text, .body, lines: 0)
        super.init(frame: .zero)
        layer?.cornerRadius = 7
        layer?.shadowOpacity = 0
        accessibleName = text
        label.setContentCompressionResistancePriority(.required, for: .vertical)
        self.onClick = onClick
        addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            label.topAnchor.constraint(equalTo: topAnchor, constant: 6),
            label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
}
