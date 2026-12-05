import CryptoKit
import Foundation
import LocalAuthentication
import Security
import WebKit
import AppKit

struct PendingConfirm: Codable, Hashable {
    let id: String
    let action: String
    let label: String
    let from: String
    let expires: Double
}

final class LocalAuth {
    static let shared = LocalAuth()

    private var keyFile: URL { URL(fileURLWithPath: Instance.home).appendingPathComponent("local-auth-key") }
    private var handled = Set<String>()
    private(set) var problem: String?
    private var toldProblem = false

    private func accessControl() -> SecAccessControl? {
        SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                                        [.privateKeyUsage, .userPresence], nil)
    }

    private func publicKey() -> P256.Signing.PublicKey? {
        guard SecureEnclave.isAvailable else {
            problem = "This Mac has no Secure Enclave, so Thoth cannot confirm with Touch ID or your password here"
            return nil
        }
        if let data = try? Data(contentsOf: keyFile),
           let k = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: data) {
            return k.publicKey
        }
        let k: SecureEnclave.P256.Signing.PrivateKey
        do {
            guard let access = accessControl() else { throw CocoaError(.featureUnsupported) }
            k = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        } catch {
            NSLog("Thoth: cannot make the confirmation key: \(error)")
            problem = "Thoth cannot make its confirmation key on this Mac (\((error as NSError).code)), so it cannot confirm with Touch ID or your password here"
            return nil
        }
        do {
            try FileManager.default.createDirectory(at: keyFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try k.dataRepresentation.write(to: keyFile, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: keyFile.path)
        } catch {
            NSLog("Thoth: cannot save the confirmation key: \(error)")
            return nil
        }
        return k.publicKey
    }

    private(set) var myKeyId = ""
    private var warnedKeyId = ""

    private var publicFile: URL { URL(fileURLWithPath: Instance.home).appendingPathComponent("local-auth.json") }

    func hello() {
        guard let pub = publicKey() else {
            if let p = problem, !toldProblem { toldProblem = true; Toast.error(p) }
            return
        }
        let der = pub.derRepresentation
        let b64 = der.base64EncodedString()
        myKeyId = String(SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined().prefix(16))
        if let data = try? Data(contentsOf: publicFile),
           let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let k = j["publicKey"] as? String {
            if k != b64 { otherKey(String(SHA256.hash(data: Data(base64Encoded: k) ?? Data()).map { String(format: "%02x", $0) }.joined().prefix(16))) }
            return
        }
        do {
            let body = try JSONSerialization.data(withJSONObject: ["publicKey": b64])
            try body.write(to: publicFile, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: publicFile.path)
            problem = nil
        } catch {
            problem = "Thoth cannot write \(publicFile.path): \(error.localizedDescription)"
            Toast.error(problem ?? "")
        }
    }

    func checkKey(_ serverKeyId: String?) {
        guard let id = serverKeyId, !id.isEmpty, !myKeyId.isEmpty, id != myKeyId else { return }
        otherKey(id)
    }

    private func otherKey(_ id: String) {
        guard id != warnedKeyId else { return }
        warnedKeyId = id
        problem = "Another confirmation key is registered with Thoth on this Mac"
        let text = "Thoth on this Mac holds a confirmation key that is not this app's. Another program may have put it in \(publicFile.path). Until this is fixed, approving computers, codes and removing computers do not work.\n\nTo fix it: quit Thoth, remove that file, run “thoth restart” in Terminal, and open Thoth again."
        if Instance.background { Toast.error(text); return }
        let a = NSAlert()
        a.alertStyle = .critical
        a.messageText = "Another confirmation key is registered"
        a.informativeText = text
        a.addButton(withTitle: "OK")
        a.runModal()
    }

    func confirm(_ p: PendingConfirm, done: @escaping ([String: Any]) -> Void, fail: @escaping (String) -> Void) {
        if handled.contains(p.id) { return }
        handled.insert(p.id)
        guard let data = try? Data(contentsOf: keyFile) else {
            fail(problem ?? "Thoth has no confirmation key on this Mac. Quit Thoth and open it again")
            return
        }
        let ctx = LAContext()
        ctx.localizedCancelTitle = "Cancel"
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: p.label) { ok, error in
            var signature: String?
            if ok, let k = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: data, authenticationContext: ctx),
               let sig = try? k.signature(for: Data("thoth-local-auth\n\(p.id)\n\(p.action)".utf8)) {
                signature = sig.derRepresentation.base64EncodedString()
            }
            DispatchQueue.main.async {
                guard let signature else {
                    Backend.shared.send("localAuthCancel", ["id": p.id], fail: { _ in }, done: nil)
                    let cancelled = (error as? LAError)?.code == .userCancel || (error as? LAError)?.code == .appCancel
                    fail(cancelled || error == nil ? "Not confirmed, so nothing was done"
                                                   : "Not confirmed: \(error?.localizedDescription ?? "")")
                    return
                }
                Backend.shared.send("localAuthConfirm", ["id": p.id, "signature": signature], fail: fail, done: done)
            }
        }
    }

    private var waiting: [PendingConfirm] = []

    func onState(_ list: [PendingConfirm]) {
        waiting = list
        handled.formIntersection(list.map(\.id))
        if !bridged.isEmpty { runBridged() }
    }

    private var bridged: [String: Date] = [:]

    private func runBridged() {
        let now = Date()
        bridged = bridged.filter { now.timeIntervalSince($0.value) < 10 }
        for (id, _) in bridged {
            guard let p = waiting.first(where: { $0.id == id }) else { continue }
            bridged[id] = nil
            confirm(p, done: { _ in }, fail: { message in
                if !message.hasPrefix("Not confirmed") { Toast.error(message) }
            })
        }
    }

    final class Bridge: NSObject, WKScriptMessageHandler {
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            let origin = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1",
                  origin.port == Backend.shared.port,
                  let body = message.body as? [String: Any], let id = body["id"] as? String,
                  id.count == 32, id.allSatisfy(\.isHexDigit) else { return }
            LocalAuth.shared.bridged[id] = Date()
            LocalAuth.shared.runBridged()
        }
    }

    func cancel(_ p: PendingConfirm) {
        handled.insert(p.id)
        Backend.shared.send("localAuthCancel", ["id": p.id], fail: { _ in }, done: nil)
    }

    func isHandling(_ id: String) -> Bool { handled.contains(id) }
}
