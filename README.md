<h1 align="center">Thoth</h1>
<p align="center">One memory for Claude Code and Codex, on every device you use. Even a brand-new one.</p>

<p align="center">
  <a href="#install"><b>Install</b></a> · <a href="https://thoth.build">Website</a> · <a href="docs/self-host.md">Self-host guide</a> · <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Linux-555?logo=apple" alt="macOS and Linux" />
</p>

<p align="center">
  <img src="https://thoth.build/media/mac-home.jpg" alt="Thoth: the request box and a session that needs you" width="900" />
</p>

## Features

<table>
<tr>
<td width="40%" valign="middle">
<h3>One request box</h3>
Type a request once. A router picks the session that already has the context, or starts a new one in the right folder, and sends the text. A session that needs you shows its choice buttons here.
</td>
<td width="60%">
<img src="https://thoth.build/media/mac-home.jpg" alt="Request box" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>Every session in one place</h3>
Each Claude Code and Codex session, grouped by project folder, with its state: needs you, working, ready, not running. Sessions run in tmux, so closing the panel never stops one.
</td>
<td width="60%">
<img src="https://thoth.build/media/mac-sessions.jpg" alt="All sessions" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>Chat or terminal</h3>
A rendered chat (markdown, code with Copy, tables, math, diagrams, image previews, collapsible tool calls, thinking) or the real terminal of the session. Switch with one click.
</td>
<td width="60%">
<img src="https://thoth.build/media/mac-terminal.jpg" alt="Session terminal" width="100%" />
</td>
</tr>
</table>

- **The brain** — An index of every session and memory file on every device, with search. Any session can ask it through MCP tools (`brain_search`, `brain_grep`, `brain_get_session`, `brain_remember`).
- **Two tools, one memory** — Claude Code and Codex read the same memory. Each can use what the other did.
- **A new device knows everything from day one** — Connect it, and the agents there can use your work from every other device.
- **Move work between devices** — Continue a session from another computer on this Mac.
- **Yours** — The memory lives on your own server ([self-host guide](docs/self-host.md)) or on your Mac. Full transcripts stay on your devices.
- **All your computers, from any one** — A Mac, a Linux machine or a Windows PC joins your brain, and every computer is equal: there is no main computer. The panel on any of them lists the sessions of all of them, grouped by computer name (the same name everywhere), and another computer's session has the same Chat, Terminal (live, you can type) and Changes as a local one. The request box can start a session on any computer, and any computer can approve a new one (the join request shows at the top of the sidebar, or Settings > Change the brain…) and update an older one with one click. **Fetch result** brings the work of a session to the computer that started it. The computers connect through a cloud brain ([self-host guide](docs/self-host.md)) and the Thoth relay, end-to-end encrypted: no open port, no SSH, and changes are pushed (no polling once both computers run the current Thoth).
- **Add a computer with one prompt** — Settings > Add Computer gives a ready-made prompt. Paste it into Claude Code on the new computer (macOS, Linux, or Windows 10/11): it installs Thoth, joins it to your brain, keeps the computer on if you want (`thoth always-on`) and checks the result (`thoth doctor`).
- **Native Mac app** — Swift and AppKit, with a native terminal (SwiftTerm).
- **Web panel** — The same panel in a browser, for Linux, Windows (as an app window) or any other computer: sessions, chat, terminal, the request box and your devices.
- **Slash commands, tidy and restore** — Type `/` in the request box for the session's commands. Select several sessions to close them at once, or let the model tidy the list. After a crash or a restart the panel brings back its sessions, the open page and your drafts.
- **Composer** — Paste, drop or attach images, PDFs, text, data and code files. Drafts are kept per session.
- **Notifications** — A notification and a Dock badge when a session needs you.
- **Open source** — Free and MIT-licensed.

## Install

macOS or Linux on x86_64 or arm64 (for Windows 10/11, see [Windows](#windows) below). You need only `curl`: the install downloads one self-contained bundle for your computer (about 80–100 MB) with Thoth and its packages, Node.js 22, Python 3, tmux and, on a Mac, the app. Nothing is compiled, npm does not run, and no Homebrew, Xcode or sudo is needed. Claude Code (`claude`) runs the sessions: the installer installs it with its official installer when it is missing.

### One line (recommended)

No copy of the code is needed (from a release of this repository):

```bash
curl -fsSL https://github.com/WayneWei228/thoth/releases/latest/download/install.sh | bash
```

It downloads `thoth-<platform>.tar.gz` (darwin-arm64, darwin-x64, linux-x64 or linux-arm64), checks its SHA-256, puts it in `~/.local/share/claude-panel` (`app/`, `node/`, `python/`, `tools/`) and runs its `scripts/install.sh`: the command `thoth`, the bundle's tmux and python3 in `~/.local/bin` when the computer has none, the app in `~/Applications` (signed with this Mac's own local identity, so macOS keeps its permissions over updates), Claude Code, the services (server and brain), and the setup page. Run the same line again to update: your settings and sessions stay.

To remove Thoth: `curl -fsSL https://github.com/WayneWei228/thoth/releases/latest/download/install.sh | bash -s -- --uninstall`. It removes the services, the program files, the app, the `thoth` command and the links and PATH lines the installer added. Your settings, your sessions and the brain's data stay (`~/.config/cc-panel`, `~/.config/cc-brain`).


### From a copy of the code

```bash
scripts/install.sh      # a development install: needs Node.js 22.18+, tmux, python3 (and the Command Line Tools for
                        # the Mac app); every package (npm ci), the hooks, the app built from source, Claude Code
thoth                   # macOS: the app (or double-click the app in ~/Applications)
thoth web               # web panel; on a machine without a desktop it prints how to open it from your laptop
```

### Windows

Windows 10 (version 1809 or newer) and Windows 11 run Thoth in Windows itself. WSL is not needed. In PowerShell (a normal window, not "as administrator"), run:

```powershell
irm https://github.com/WayneWei228/thoth/releases/latest/download/install.ps1 | iex
```

It installs:

- The bundle `thoth-win32-x64.tar.gz` (checked against its SHA-256): Thoth with its packages, Node.js 22 and Python 3 (it runs the brain), in `%USERPROFILE%\.local\share\claude-panel`. npm does not run.
- Git for Windows, if it is missing (Windows may ask for administrator rights). Git Bash runs the sessions (Claude Code needs it too).
- The tasks `ThothServer` and `ThothBrain`: the server (7878) and the brain (7879) start when you sign in to Windows.
- **Thoth** in the Start menu: it opens the panel as an app window (Microsoft Edge), with its own taskbar button.
- The command `thoth`, for PowerShell, cmd and Git Bash: `thoth` (opens the window), `thoth start | stop | restart | status`, `thoth doctor`, `thoth setup`, `thoth always-on`, `thoth services install | status | uninstall`.

Run the same line again to update; your sessions keep running. When Claude Code is missing, the installer installs it with its official installer (`irm https://claude.ai/install.ps1 | iex`); log in once. The sessions run in Thoth's own terminal program (thoth-mux), so tmux is not needed.

To remove Thoth: `& ([scriptblock]::Create((irm <the same address>))) -Uninstall`. Your settings, your sessions and the brain's data stay.

**The second way, WSL 2:** Thoth also runs inside WSL 2 (Windows 10 version 2004 or newer) as it does on Linux. Open Ubuntu and use the Linux line above there, or paste the prompt of Settings > Add Computer into Claude Code in Ubuntu; `thoth always-on` then also keeps WSL running.

A PC can also join only as a device of the brain: run the PowerShell command that the panel's setup page shows for that PC. Its Claude Code and Codex sessions are then indexed and searchable.

### Keep it running after logout and reboot

`thoth services install` starts the server (7878) and the brain (7879) as background services: systemd user units plus linger on Linux, launchd agents (`com.claudepanel.server`, `com.claudepanel.brain`) on macOS, Scheduled Tasks (`ThothServer`, `ThothBrain`, at logon) on Windows. `thoth services status | uninstall` show or remove them.

Something wrong? `thoth doctor` names each fault with its cause and the exact fix (server or brain down, port busy, tmux missing, Node older than 22, Claude Code missing or not logged in, a failing service, a full disk). `thoth doctor --fix` repairs what is safe.

## Why Thoth?

Your agents forget, and they do not share:

- Claude Code does not know what Codex did, and Codex does not know what Claude Code did.
- What an agent learned on your laptop is not there on your other computer.
- So you explain the same context again.

Thoth keeps one memory for all of them. The brain indexes every session and memory file on every device. Any session can search it, so an agent on a new device can use the work you did on the others. The request box sends each request to the session that already has the context, so you stop repeating yourself.

## Commands

| Command | What it does |
| --- | --- |
| `thoth` | Opens the Mac app (Windows: the panel's app window) |
| `thoth web` | Starts the web panel |
| `thoth stop` / `restart` / `status` | Stops or restarts the server (sessions keep running), or shows it and its sessions |
| `thoth tui` | Attaches to the sessions in tmux |
| `thoth adopt` | Moves the Codex session you type it in into the panel |
| `thoth services install \| status \| uninstall` | Background services for the server and the brain |
| `thoth setup --hub <cloud brain>` | Joins this computer to your cloud brain (every computer is equal; an old `--role` is accepted and changes nothing) |
| `thoth always-on [--status \| --undo]` | Keeps this Mac or Windows PC on (no sleep, on battery and with the lid closed too; in WSL, WSL keeps running) |
| `thoth doctor [--fix \| --json]` | Finds faults and names the fix |

**Move a session into the panel:** in any terminal (VS Code, iTerm, Terminal) where Claude Code is running, type `/panel`. That Claude exits, the panel resumes the same conversation, and the app opens it. For Codex, type `!thoth adopt` in Codex (after its first message): that Codex exits and the panel resumes it with `codex resume`.

**Rebuild the app:** `macos/build-app.sh`. Run `scripts/signing-identity.sh` once before: it makes a local signing certificate, so macOS keeps the app's Accessibility and Screen Recording grants after a rebuild.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| ⌘ N | New request |
| ⌘ ⇧ N | New session |
| ⌘ 0 | Home |
| ⌘ L | All sessions |
| ⌘ E | All devices |
| ⌘ 1–9 | Jump to session 1–9 |
| ⌃ ⌘ S | Toggle sidebar |
| ⌘ W | Close window |
| ⌘ Q | Quit |

## Central brain

A read-only index of every Claude Code and Codex session on every device, with search. Shown in the app under **All Devices**.

```bash
# devices: ~/.config/cc-brain/devices.json, e.g.
# [ {"name": "my-mac", "transport": "local"},
#   {"name": "my-pc", "transport": "ssh", "python": "py -3",
#    "ssh": ["-i", "~/.ssh/key", "-o", "IdentitiesOnly=yes", "user@192.168.x.x"]} ]
python3 brain/brain.py sync --all     # pull from every device
python3 brain/brain.py search "login bug"   # search from the terminal
python3 brain/brain.py serve          # API on 127.0.0.1:7879, sync every 2 min
brain/install-mac.sh                  # optional: run serve as a launchd agent
```

- `brain/collector.py` runs on each device (Python stdlib, macOS/Windows/Linux), read-only, redacts secrets.
- The brain pulls over SSH and deploys the collector itself; no device opens a port.
- Same project across devices = same git remote (else same folder name).
- Memories (Claude memory files, Codex AGENTS.md/memories) are shared too. `brain/mcp_server.py` gives any session the tools `brain_search`, `brain_project_context`, `brain_list_devices`, `brain_grep`, `brain_get_session`, `brain_remember`. The brain keeps the whole dialogue of every session: `brain_grep` searches it like grep on files, and `brain_get_session` reads the messages around a hit. Register it yourself: `claude mcp add brain -- python3 -I <repo>/brain/mcp_server.py`.
- Handoff: `python3 brain/handoff.py --from <device> --sid <id> --to <device> --run panel|headless|none` moves the work (code as a git bundle through the brain, nothing pushed; the source is never touched) and starts an agent there with a handoff packet. In the app: All Devices → **Continue on This Mac**.

## How it works

```
 ┌────────────────── Thoth UI ─────────────────┐
 │ Ask box · session cards · terminal · buttons │
 └───────────────┬─────────────────────────────┘
        HTTP + WebSocket (127.0.0.1:7878)
 ┌───────────────┴─────────────────────────────┐
 │ server.ts                                    │
 │  poll tmux every 1.5 s → state per session   │
 │  actions → tmux send-keys / new-window       │
 │  router → claude -p (haiku) → send/new/ask   │
 └───────────────┬─────────────────────────────┘
          tmux session "cc"
   ┌──────────┬──────────┬──────────┐
   │ claude   │ claude   │ claude   │  one window per session
   │ ~/proj-a │ ~/proj-b │ ~/notes  │
   └──────────┴──────────┴──────────┘
```

- State comes from the pane text: a "❯" menu with sibling lines = needs you; the spinner line "✳ Word… (5s · …)" = working; a shell in the pane = not running.
- "Open elsewhere": a `claude` process outside the panel uses the same folder (for example in VS Code). Type `/exit` there before you resume here.
- Session names you set are stored as the tmux window option `@label`, so programs that rename windows cannot overwrite them.

### Router

The Ask box sends text to `POST /api/route`. A headless `claude -p --model haiku` call with a JSON schema reads each session's name, folder, title, last request, last reply and recent topics, and returns `send`, `new` or `ask`:

| Decision | Condition | Result |
| --- | --- | --- |
| send | confidence ≥ 0.75 | Text goes to that session; the UI opens it |
| new | confidence ≥ 0.75 | New session in that folder, then the text |
| ask | otherwise | Buttons to pick a session or a folder |

Messages wait until the target session is idle. A stopped session starts first. A session at a choice prompt is not interrupted. `CC_ROUTER_MODEL` sets the model.

`POST /api/route` also takes `folder` and `agent` (`claude` or `codex`): what the user chose for a new session. They are used only when the request starts a new session; a request that goes to an existing session ignores them. A folder that does not exist or an unknown agent gives HTTP 400.

## FAQ

### Which agents does Thoth work with?

Claude Code and Codex. Both run as sessions in the panel, and both can read the brain.

### What platforms does it support?

The panel runs on macOS (native app), Linux (web panel) and Windows 10/11 (the web panel as an app window, installed with one line in PowerShell; no WSL). WSL 2 also works, as a second way.

### Where does my data go?

The memory lives on your own server or on your Mac. Full transcripts stay on your devices. The collector redacts secrets before it sends anything to the brain. See the [self-host guide](docs/self-host.md) and [SECURITY.md](SECURITY.md).

### Does closing the panel stop my sessions?

No. Sessions run in tmux. The panel only shows them and sends them text.

### Can I keep using Claude Code in my own terminal?

Yes. Type `/panel` in that terminal to move the session into Thoth, or leave it where it is. The panel marks a folder as "open elsewhere" when a `claude` process outside the panel uses it.

### Is Thoth made by Anthropic or OpenAI?

No. It is an independent open-source project.

### Is Thoth free?

Yes. It is open source under the MIT license.

### I found a bug or have an idea?

Open an [issue](https://github.com/WayneWei228/thoth/issues) on GitHub.

## Files

| Path | Purpose |
| --- | --- |
| `server.ts` | Backend: tmux bridge, state, actions, router, terminal streaming |
| `macos/` | Native app (Swift + AppKit, SwiftTerm) and its build script |
| `brain/` | Central brain: collector (each device), index + API (always-on Mac) |
| `public/` | Web UI (fallback) |
| `bin/thoth` | Launcher command |
| `scripts/` | Install script, services, setup of a computer |
| `lib/` | Screen parser and router (pure) |

Runtime files: `~/.config/cc-panel/` (`server.log`, `routes.json`, `router/`, `sessions.conf`).

Instances: `CC_PANEL_PORT`, `CC_PANEL_TMUX_SOCKET` (`tmux -L`) and `CC_PANEL_HOME` give a server its own port, tmux server and state folder (`lib/instance.ts`). The app reads the same settings from its Info.plist (`CCPanelPort`, `CCPanelTmuxSocket`, `CCPanelHome`, `CCPanelURLScheme`).

## License

Thoth is open source under the [MIT license](LICENSE).
