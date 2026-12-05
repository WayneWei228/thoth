import Foundation

enum AttachNote {
    static func attachable(_ url: URL, allowed: Set<String>) -> Bool {
        guard allowed.contains(url.pathExtension.lowercased()), !url.hasDirectoryPath else { return false }
        return (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) != true
    }

    static func rejected(_ urls: [URL], allowed: Set<String>) -> [String] {
        urls.filter { !attachable($0, allowed: allowed) }.map(\.lastPathComponent)
    }

    static func note(_ names: [String]) -> String? {
        guard !names.isEmpty else { return nil }
        return "Not attached (Claude Code reads only images, PDFs and text or code files): " + names.joined(separator: ", ")
    }
}
