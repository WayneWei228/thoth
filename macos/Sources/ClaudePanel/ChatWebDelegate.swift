import AppKit
import WebKit

final class ChatWebDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    enum Decision: Equatable { case allow, cancel, openOutside }

    static let externalSchemes: Set<String> = ["http", "https", "mailto"]

    static func isOwnServer(_ url: URL, base: URL) -> Bool {
        guard let host = url.host?.lowercased(), url.port == base.port else { return false }
        return host == "localhost" || host == "::1" || host == "[::1]" || host.hasPrefix("127.")
    }

    static func decide(_ url: URL?, linkClick: Bool, mainFrame: Bool, current: URL?, base: URL) -> Decision {
        guard let url else { return .cancel }
        if mainFrame, url.scheme == base.scheme, url.host == base.host, url.port == base.port,
           url.path == "/chat.html" { return .allow }
        if let current, url.fragment != nil, sameDocument(url, current) { return .allow }
        guard linkClick, let scheme = url.scheme?.lowercased(), externalSchemes.contains(scheme) else { return .cancel }
        return isOwnServer(url, base: base) ? .cancel : .openOutside
    }

    private static func sameDocument(_ a: URL, _ b: URL) -> Bool {
        var x = URLComponents(url: a, resolvingAgainstBaseURL: false)
        var y = URLComponents(url: b, resolvingAgainstBaseURL: false)
        x?.fragment = nil
        y?.fragment = nil
        return x != nil && x?.url == y?.url
    }

    private var wanted: URL?
    private var retry: DispatchWorkItem?

    func load(_ url: URL, in web: WKWebView) {
        retry?.cancel()
        wanted = url
        web.load(URLRequest(url: url))
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let url = action.request.url
        if Self.decide(url, linkClick: true, mainFrame: true, current: nil, base: Backend.shared.base) == .openOutside,
           let url { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let d = Self.decide(url, linkClick: action.navigationType == .linkActivated,
                            mainFrame: action.targetFrame?.isMainFrame != false, current: webView.url,
                            base: Backend.shared.base)
        if d == .openOutside, let url { NSWorkspace.shared.open(url) }
        decisionHandler(d == .allow ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(webView, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(webView, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let wanted { load(wanted, in: webView) }
    }

    private func loadFailed(_ webView: WKWebView, _ error: Error) {
        let e = error as NSError
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        guard let url = wanted else { return }
        retry?.cancel()
        let item = DispatchWorkItem { [weak self, weak webView] in
            guard let self, let webView, self.wanted == url else { return }
            self.load(url, in: webView)
        }
        retry = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: item)
    }
}
