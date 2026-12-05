import AppKit

enum Instance {
    private static func value(_ plistKey: String, _ envKey: String) -> String? {
        if let v = Bundle.main.object(forInfoDictionaryKey: plistKey) as? String, !v.isEmpty { return v }
        if let v = ProcessInfo.processInfo.environment[envKey], !v.isEmpty { return v }
        return nil
    }

    static let port = Int(value("CCPanelPort", "CC_PANEL_PORT") ?? "") ?? 7878
    static let home = value("CCPanelHome", "CC_PANEL_HOME") ?? NSHomeDirectory() + "/.config/cc-panel"
    static let tmuxSocket: String? = value("CCPanelTmuxSocket", "CC_PANEL_TMUX_SOCKET")
    static let urlScheme = value("CCPanelURLScheme", "CC_PANEL_URL_SCHEME") ?? "claudepanel"
    static let downloads: URL = value("CCPanelDownloads", "CC_PANEL_DOWNLOADS").map { URL(fileURLWithPath: $0) }
        ?? FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    static let isTest = value("CCPanelInstance", "CC_PANEL_INSTANCE") != nil

    static let dictationFile: String? = isTest
        ? (Bundle.main.object(forInfoDictionaryKey: "CCPanelEnv") as? [String: String])?["CC_PANEL_DICTATION_WAV"]
        : nil

    static var tmuxArgs: [String] { tmuxSocket.map { ["-L", $0] } ?? [] }

    static let background = isTest && value("CCPanelBackground", "CC_PANEL_BACKGROUND") == "1"

    static let pasteboard: NSPasteboard = background
        ? NSPasteboard(name: NSPasteboard.Name("cc-panel-verify-" + (value("CCPanelInstance", "CC_PANEL_INSTANCE") ?? "x")))
        : .general

    static func activate() {
        if !background { NSApp.activate(ignoringOtherApps: true) }
    }

    static func serverEnvironment(_ base: [String: String]) -> [String: String] {
        var env = base
        env["CC_PANEL_PORT"] = String(port)
        env["CC_PANEL_HOME"] = home
        env["CC_PANEL_URL_SCHEME"] = urlScheme
        if let s = tmuxSocket { env["CC_PANEL_TMUX_SOCKET"] = s } else { env.removeValue(forKey: "CC_PANEL_TMUX_SOCKET") }
        if let tag = value("CCPanelInstance", "CC_PANEL_INSTANCE") { env["CC_PANEL_INSTANCE"] = tag } else { env.removeValue(forKey: "CC_PANEL_INSTANCE") }
        if isTest, let extra = Bundle.main.object(forInfoDictionaryKey: "CCPanelEnv") as? [String: String] {
            for (k, v) in extra where k.hasPrefix("CC_") || k == "CODEX_HOME" || k == "PI_CODING_AGENT_DIR" { env[k] = v }
        }
        return env
    }
}
