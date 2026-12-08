# Run your brain on your own server

The brain keeps the index of your Claude Code and Codex sessions from all your computers.
You can run it on your own server in the cloud. Then each computer connects to it over HTTPS,
from any network. No VPN, no open ports on your computers, no SSH between them.

This guide is for version A of the cloud brain.

## What you need

- A server with **Ubuntu 24.04** and a **public IPv4 address**. The smallest size is enough
  (1 vCPU, 1 GB RAM, 10 GB disk). For example: AWS EC2 t3.micro/t3.small, Hetzner CX22,
  DigitalOcean Basic.
- SSH access with a key, as a user that can run `sudo`.
- Ports **80 and 443 open** in your cloud provider's firewall (AWS: security group; Hetzner and
  DigitalOcean: cloud firewall, if you use one). Let's Encrypt uses port 80 to give you the
  HTTPS certificate.
- A domain name is **not** needed. The server gets a free name: `<your-ip-with-dashes>.sslip.io`
  (for 203.0.113.7: `203-0-113-7.sslip.io`). You can use your own domain if you want.

## Install (one command, made by Thoth)

1. In Thoth on your computer: **Setup > Your brain > My cloud brain**. Type the server's public IP
   address (or your domain) and choose **Create cloud brain**.
2. Thoth shows one command. Paste it on the server over SSH:

   ```sh
   ssh you@203.0.113.7
   curl -fsSL https://thoth.build/brain-install.sh | sudo bash -s -- --ip 203.0.113.7 --first-device-hash 3f1c…
   ```

3. Wait. The installer takes 1 to 3 minutes. Thoth shows "Waiting for the server" and joins by itself
   as soon as the brain answers: this computer is the first one. You copy nothing back.
4. Thoth shows your **recovery key** once. Write it down or put it in your password manager (not on
   the computer) and choose **I saved it**. See "Recovery key" below.

The command holds only a fingerprint (SHA-256) of a one-time code that stays on your computer. The
server never sees the code, so the command is safe in the server's shell history. The code works once,
for 24 hours after the install, and only while the brain has no computer. Made a new command in Thoth?
The old one stops working.

With your own domain (first add a DNS A record `brain.example.com -> 203.0.113.7`), type the domain in
Thoth: the command then has `--domain brain.example.com`. You can add `--email you@example.com`: Let's
Encrypt uses it to warn you before a certificate expires (Caddy renews certificates by itself, so you
normally get no mail).

### Without the command from Thoth

You can also copy the Thoth bundle to the server and run the installer from it:

```sh
scp claude-panel.tgz you@203.0.113.7:
ssh you@203.0.113.7
tar xzf claude-panel.tgz
sudo bash claude-panel/brain/deploy/install-server.sh [--domain brain.example.com]
sudo brain-server first-device
```

`brain-server first-device` prints a one-time **first-device link** `ccbrain://<server>/#code=…`. It
works once, for 15 minutes, and only while the brain has no computer. In Thoth's setup page, paste it in
**Join my brain** (or in a terminal: `thoth setup --connect '<link>'`).

## More computers

Every other computer asks to join: on its first start, Thoth shows **Join my brain** with one field for
the brain address (a joined computer shows it in Setup, with Copy Address). The new computer then shows
6 digits, and you approve it in Thoth on any computer that has joined already, if that one shows the
same digits (every joined computer is equal). Or you make a one-time code there (Add Computer).

## What the installer sets up

```
 your computers ──HTTPS 443──▶ Caddy ──▶ 127.0.0.1:7879 brain.py ──▶ /var/lib/claude-brain/brain.db
                               (certificate,                 (systemd service,
                                HTTP→HTTPS,                   user ccbrain)
                                security headers)
 ufw: only 22, 80, 443 in.  Port 7879 is never reachable from outside.
```

| Part | Where | Notes |
| --- | --- | --- |
| Brain code | `/opt/claude-brain` | owned by root; the service can only read it |
| Data | `/var/lib/claude-brain` | `brain.db`, `backups/`; only the user `ccbrain` can read it |
| Service | `claude-brain.service` | `python3 brain.py serve` on 127.0.0.1:7879; restarts by itself; starts at boot; locked down (no new privileges, read-only system, private /tmp, no devices, system call filter) |
| HTTPS | Caddy (`/etc/caddy/Caddyfile`) | free Let's Encrypt certificate, renewed by itself; plain HTTP redirects to HTTPS |
| Logs | `journalctl -u claude-brain -u caddy`, `/var/log/caddy/claude-brain-access.log` | tokens are removed: no `Authorization` header and no query string is written |
| Firewall | ufw | allows only SSH (22), 80 and 443 in |
| Backup | `claude-brain-backup.timer` | every night about 03:15 UTC; keeps the newest 7 in `/var/lib/claude-brain/backups` |
| Settings | `/etc/claude-brain/server.conf` | host name, domain, email; used again by updates |

### SSH check

The installer checks that SSH accepts keys only. If your server still accepts passwords, it
prints a warning and the exact commands to fix it. It does **not** change SSH itself, because a
wrong SSH change can lock you out. Before you run the fix, open a second terminal and make sure
your key login works.

## Daily use: `brain-server`

| Command | What it does |
| --- | --- |
| `sudo brain-server status` | services, health, certificate, firewall, SSH, last backup, free disk |
| `sudo brain-server logs` | last 200 log lines of the brain and Caddy (`logs -f` to follow) |
| `sudo brain-server backup` | back up the database now |
| `sudo brain-server update claude-panel.tgz` | install a new version (see below) |
| `sudo brain-server first-device` | a new one-time link for the first computer (and a QR code); refused once a computer has joined |
| `sudo brain-server recovery-key <fingerprint>` / `--clear` | keep the recovery key Thoth made (replaces an old one) / remove it |
| `sudo brain-server uninstall` | remove the brain, Caddy and the command; keeps your data |
| `sudo brain-server uninstall --purge` | the same, and deletes all data and certificates |

## Update

Copy the new bundle to the server, then:

```sh
sudo brain-server update claude-panel.tgz
```

It backs up the database, checks the new code, swaps it in, and restarts the brain. If the new
brain does not start, it goes back to the old code by itself and tells you. Your data, every
computer's key, the recovery key and the certificate stay the same.

## Backups

Backups are on the same disk as the brain. To keep a copy somewhere else, copy them now and then:

```sh
scp you@203.0.113.7:/var/lib/claude-brain/backups/brain-*.db ./brain-backups/
```

(The files belong to `ccbrain`. Copy them first with
`sudo install -o $USER /var/lib/claude-brain/backups/<file> ~/` if you cannot read them.)

Restore a backup:

```sh
sudo systemctl stop claude-brain
sudo install -o ccbrain -g ccbrain -m 600 /var/lib/claude-brain/backups/brain-<time>.db /var/lib/claude-brain/brain.db
sudo rm -f /var/lib/claude-brain/brain.db-wal /var/lib/claude-brain/brain.db-shm
sudo systemctl start claude-brain
```

## Problems

| You see | Cause and fix |
| --- | --- |
| "no certificate yet" at the end of the install | Ports 80/443 are closed in your cloud provider's firewall. Open them. Caddy keeps trying; check with `sudo brain-server status`. |
| "port 80 is used by 'nginx'" (or apache2) | Another web server runs on this machine. Stop it (`sudo systemctl disable --now nginx`) or use a clean server. |
| "… does not point to …" with `--domain` | The DNS A record is missing or not updated yet. Add it; Caddy gets the certificate when DNS is right. |
| "this is a private address" | The server has no public IP (or the IP check failed). Give the public IP with `--ip 203.0.113.7`. |
| Thoth keeps "Waiting for the server" | Run `sudo brain-server status` on the server. Every line must say `ok` (most often ports 80/443 are closed). Thoth tries again by itself. |
| "The brain did not accept this computer's first-device code" | The code works once, for 24 hours after the install, and only while the brain has no computer. Choose Start over in Thoth and paste the new command (it registers the new code; data stays), or use `sudo brain-server first-device`. |
| The link does not work in the panel | Run `sudo brain-server status` on the server. Every line must say `ok`. A first-device link works once, for 15 minutes: make a new one with `sudo brain-server first-device`. |
| "the brain already has a device" | The first computer has joined. Add more computers from Thoth on it (a join request or a one-time code). |

## Recovery key

Thoth makes the recovery key on your computer after the first computer joins, and shows it until you
choose **I saved it**; the brain keeps only its fingerprint. Only the first computer saves it this way,
in the hour after it joined. Otherwise (a brain from before has none: Thoth shows **Make a recovery
key**) Thoth shows a command for the server, `sudo brain-server recovery-key <fingerprint>`; run it
over SSH and choose **I ran it**.

The recovery key is for the day every computer is lost. Use it as the code of the link:
`ccbrain://<your server>/#code=<recovery key>`, pasted on the Setup page (not on a command line: shell
history keeps it). It works at any time: the computer that joins with it becomes the first computer and
**every other computer is disconnected** (their sessions and memories stay in the brain); each of them
joins again with a code or an approval from it. It is rate limited like codes. So keep it offline (on
paper): whoever has it can take over the brain. Leaked or lost? Remove it on the server
(`sudo brain-server recovery-key --clear`), then make a new one in Thoth.

## Known limits

- The prompt helper (`/api/enrich`, used by the prompt hook) runs Claude Code on the brain's machine.
  A server without Claude Code cannot answer it; this request fails on a self-hosted brain for now.
  Search, sessions, memories and devices work.

## Security notes

- Only Caddy faces the internet. The brain listens on 127.0.0.1 only.
- Every request except `/api/health` needs a token (a computer's own device token).
  These checks are in `brain.py`, not in Caddy. The service runs
  with `CC_BRAIN_LOCAL_TRUST=0`, so even a request from the server itself needs a token.
- Every computer holds only its own device key. Removing a computer stops only its key.
- The first-device link puts the code after `#`. Browsers and apps never send that part to a server,
  so it does not appear in any log.
- Caddy forwards the client address in `X-Forwarded-For` and ignores the value a client sends,
  so the brain can trust it for rate limits.
- Ubuntu installs security updates by itself (unattended-upgrades is on by default). Reboot now and
  then; the brain starts again by itself.
