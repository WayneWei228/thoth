import AppKit
import WebKit

final class SetupWebHost: NSObject, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView = {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(LocalAuth.Bridge(), name: "thothConfirm")
        return WKWebView(frame: .zero, configuration: cfg)
    }()
    var onDone: (() -> Void)?
    var onFail: ((Error) -> Void)?

    override init() {
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setAccessibilityIdentifier("setup.web")
    }

    func load() { web.load(URLRequest(url: Backend.shared.base.appendingPathComponent("setup.html"))) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, url.host == "127.0.0.1", url.port == Backend.shared.port, url.path == "/" || url.path.isEmpty {
            decisionHandler(.cancel)
            onDone?()
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { onFail?(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { onFail?(error) }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let parts = Self.confirmParts(message)
        let a = NSAlert()
        a.messageText = parts.title
        a.informativeText = parts.text
        a.addButton(withTitle: "Cancel")
        a.addButton(withTitle: parts.button).hasDestructiveAction = true
        completionHandler(a.runModal() == .alertSecondButtonReturn)
    }

    static func confirmParts(_ message: String) -> (title: String, text: String, button: String) {
        guard let q = message.firstIndex(of: "?"), message.distance(from: message.startIndex, to: q) <= 60 else {
            return (message, "", "Continue")
        }
        let question = String(message[...q])
        let rest = message[message.index(after: q)...].trimmingCharacters(in: .whitespacesAndNewlines)
        return (question, rest, String(message[..<q]))
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.runModal()
        completionHandler()
    }
}

final class SetupWindowController: NSWindowController, NSWindowDelegate {
    private let host = SetupWebHost()
    private var web: WKWebView { host.web }
    private let startingBox = NSStackView()
    private let errorBox = NSStackView()
    private let errorText = NSTextField(wrappingLabelWithString: "")
    private let diagNote = NSTextField(labelWithString: "")
    private var poll: Timer?
    private var loaded = false
    private var finishing = false
    var onFinished: (() -> Void)?

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 780),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable],
                         backing: .buffered, defer: false)
        w.title = "Set Up Thoth"
        w.minSize = NSSize(width: 560, height: 520)
        super.init(window: w)
        w.delegate = self
        w.isReleasedWhenClosed = false
        build(w)
        w.setFrameAutosaveName("ClaudePanelSetup")
        if !w.setFrameUsingName("ClaudePanelSetup") { w.center() }
    }
    required init?(coder: NSCoder) { fatalError() }

    private func build(_ w: NSWindow) {
        let root = NSView()
        w.contentView = root
        host.onDone = { [weak self] in self?.finish() }
        host.onFail = { [weak self] error in self?.loadFailed(error) }
        web.isHidden = true
        for v in [web, startingBox, errorBox] as [NSView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(v)
        }
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: root.topAnchor), web.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: root.leadingAnchor), web.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            startingBox.centerXAnchor.constraint(equalTo: root.centerXAnchor), startingBox.centerYAnchor.constraint(equalTo: root.centerYAnchor),
            errorBox.centerXAnchor.constraint(equalTo: root.centerXAnchor), errorBox.centerYAnchor.constraint(equalTo: root.centerYAnchor),
            errorBox.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
        ])

        startingBox.orientation = .vertical
        startingBox.spacing = Theme.Space.m
        let spin = NSProgressIndicator()
        spin.style = .spinning
        spin.startAnimation(nil)
        let title = NSTextField(labelWithString: "Starting Thoth…")
        title.font = Theme.font(.title, .semibold)
        title.setAccessibilityIdentifier("setup.starting")
        let sub = NSTextField(labelWithString: "This takes a few seconds.")
        sub.textColor = .secondaryLabelColor
        for v in [spin, title, sub] as [NSView] { startingBox.addArrangedSubview(v) }

        errorBox.orientation = .vertical
        errorBox.spacing = Theme.Space.m
        errorBox.alignment = .leading
        errorBox.isHidden = true
        let et = NSTextField(labelWithString: "Thoth could not start its server")
        et.font = Theme.font(.title, .semibold)
        et.setAccessibilityIdentifier("setup.error")
        errorText.textColor = .secondaryLabelColor
        errorText.setAccessibilityIdentifier("setup.error.detail")
        let copy = NSButton(title: "Copy diagnostics", target: self, action: #selector(copyDiagnostics))
        copy.setAccessibilityIdentifier("setup.copyDiagnostics")
        let retry = NSButton(title: "Try again", target: self, action: #selector(retry))
        retry.setAccessibilityIdentifier("setup.retry")
        retry.bezelColor = Theme.accent
        diagNote.textColor = .secondaryLabelColor
        let row = NSStackView(views: [copy, retry, diagNote])
        row.spacing = Theme.Space.s
        for v in [et, errorText, row] as [NSView] { errorBox.addArrangedSubview(v) }
    }

    func present() {
        finishing = false
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
        Instance.activate()
        poll?.invalidate()
        if loaded { web.reload() } else { showStarting() }
        waitForServer(deadline: Date().addingTimeInterval(30))
    }

    private func showStarting() {
        startingBox.isHidden = false; errorBox.isHidden = true; web.isHidden = true
    }

    private func showError(_ text: String) {
        startingBox.isHidden = true; errorBox.isHidden = false; web.isHidden = true
        errorText.stringValue = text
        diagNote.stringValue = ""
    }

    private func waitForServer(deadline: Date) {
        Backend.shared.fetchSetupDone { [weak self] done in
            guard let self, self.window?.isVisible == true else { return }
            if done == true, !self.loaded { self.finish(); return }
            if done != nil { self.loadPage(); return }
            if Date() > deadline {
                self.showError(Backend.shared.serverNote.map { "The server on port \(Backend.shared.port) does not answer. \($0)" }
                    ?? "The server on port \(Backend.shared.port) did not answer after 30 seconds. Copy the diagnostics and send them to whoever helps you with Thoth.")
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self] in self?.waitForServer(deadline: deadline) }
        }
    }

    private func loadPage() {
        loaded = true
        startingBox.isHidden = true; errorBox.isHidden = true; web.isHidden = false
        host.load()
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Backend.shared.fetchSetupDone { done in if done == true { self?.finish() } }
        }
    }

    private func finish() {
        poll?.invalidate(); poll = nil
        finishing = true
        let cb = onFinished
        window?.close()
        cb?()
    }

    @objc private func retry() { showStarting(); Backend.shared.start(); waitForServer(deadline: Date().addingTimeInterval(30)) }

    @objc private func copyDiagnostics() {
        let text = Backend.shared.diagnostics()
        Instance.pasteboard.clearContents()
        Instance.pasteboard.setString(text, forType: .string)
        diagNote.stringValue = "Copied."
    }

    func windowWillClose(_ notification: Notification) {
        poll?.invalidate(); poll = nil
        if !finishing {
            finishing = true
            let cb = onFinished
            DispatchQueue.main.async { cb?() }
        }
    }

    private func loadFailed(_ error: Error) {
        loaded = false
        showError("The setup page did not load: \(error.localizedDescription)")
    }
}
