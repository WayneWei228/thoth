import Foundation

enum ServerLauncher {
    nonisolated(unsafe) static var child: pid_t = 0

    static func runIfAsked(_ args: [String]) {
        guard args.count >= 2, args[1] == "--launch-server" else { return }
        guard args.count >= 3 else {
            FileHandle.standardError.write("usage: ClaudePanel --launch-server <program> [args...]\n".data(using: .utf8)!)
            exit(64)
        }
        exit(run(Array(args.dropFirst(2))))
    }

    static func run(_ command: [String]) -> Int32 {
        let sigs = [SIGTERM, SIGINT, SIGHUP]
        var block = sigset_t(), old = sigset_t(), none = sigset_t(), dflt = sigset_t()
        sigemptyset(&block); sigemptyset(&none); sigemptyset(&dflt)
        for s in sigs { sigaddset(&block, s); sigaddset(&dflt, s) }
        sigprocmask(SIG_BLOCK, &block, &old)
        defer {
            for s in sigs { signal(s, SIG_DFL) }
            sigprocmask(SIG_SETMASK, &old, nil)
        }
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setsigmask(&attr, &none)
        posix_spawnattr_setsigdefault(&attr, &dflt)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
        var cargs: [UnsafeMutablePointer<CChar>?] = command.map { strdup($0) } + [nil]
        defer { for p in cargs { free(p) } }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, command[0], nil, &attr, &cargs, environ)
        if rc != 0 {
            FileHandle.standardError.write("thoth launcher: cannot start \(command[0]): \(String(cString: strerror(rc)))\n".data(using: .utf8)!)
            return 127
        }
        child = pid
        for s in sigs {
            signal(s) { sig in if ServerLauncher.child > 0 { kill(ServerLauncher.child, sig) } }
        }
        sigprocmask(SIG_UNBLOCK, &block, nil)
        var status: Int32 = 0
        while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
        child = 0
        return exitCode(status)
    }

    static func exitCode(_ status: Int32) -> Int32 {
        let sig = status & 0x7f
        return sig == 0 ? (status >> 8) & 0xff : 128 + sig
    }
}
