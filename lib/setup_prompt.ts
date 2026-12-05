export type PromptLang = 'en' | 'zh';

export interface PromptOptions {
  install: string;
  installPs1?: string;
  hub?: string;
  join?: string;
  name?: string;
}

export const PANEL_INSTALL = 'https://thoth.build/install.sh';

function ps1(o: PromptOptions): string {
  return o.installPs1 ?? o.install.replace(/\.sh$/, '.ps1');
}

function en(o: PromptOptions, filled: boolean): string {
  const values = filled
    ? `3. Use these values. Do not ask me for them:
   cloud brain: ${o.hub ?? ''}; name: ${o.name ?? ''}; one-time code: ${o.join ?? ''} (it works once, for 15 minutes).`
    : `3. Ask me: "What is the address of your cloud brain (https://...)? Thoth on any of your computers shows it in Settings (bottom left of the sidebar)" Then wait for my answer.
   If this is my first computer, I may give you the first-device link that sudo brain-server first-device printed on my server (ccbrain://...#code=...) instead. It is a one-time secret: put it only in the command and do not repeat it to me. Tell me first that this chat is saved on this computer (in Claude Code's history), so the link is stored there too.
   You may also ask me for a short name for this computer (small letters, digits and -). Without one, Thoth uses the host name.`;
  const join = filled
    ? `4. Join. Run: thoth setup --hub ${o.hub ?? ''} --join ${o.join ?? ''} --name ${o.name ?? ''}`
    : `4. Join. Run: thoth setup --hub <address> [--name <name>]
   With a first-device link instead: thoth setup --connect '<first-device link>' [--name <name>]`;
  return `Set up this computer as a computer of my Thoth (https://thoth.build). It works on macOS, on Linux, and on Windows 10 (version 1809 or newer) or 11.
Run each step yourself in this terminal and read its output. When a step needs me, ask me and wait for my answer. Never use sleep or a loop to wait.

1. Windows and WSL only (this terminal is in WSL when /proc/version contains "microsoft"). On macOS, or on Linux that is not WSL, go to step 2. On Windows, Thoth runs in Windows itself: WSL is not needed. Run the commands of this prompt in Bash (Git Bash), not in PowerShell, unless a step names PowerShell.
   If this terminal is in WSL, Thoth is set up in WSL 2 instead: do a and b, use the Linux command of step 2 and the Windows part of step 5. A command that needs root runs with no password: wsl.exe -d "$WSL_DISTRO_NAME" -u root --exec bash -lc '<command>'. Do not run wsl --shutdown yourself (it stops this terminal too): tell me to run it in PowerShell, open Ubuntu again and paste this prompt again, then stop.
   a. Run: systemctl --user show-environment
      If it fails, systemd is off: as root, add the two lines [boot] and systemd=true to /etc/wsl.conf, then wsl --shutdown is needed (see above).
   b. As root, run: apt-get update && apt-get install -y curl   (the installer's bundle brings tmux, Python 3 and Node.js)
2. Install. Run: thoth doctor --json
   If the command is not found or does not print JSON, install Thoth.
   macOS, Linux and WSL: curl -fsSL ${o.install} | bash
   Windows: powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${ps1(o)} | iex"
   If the Windows command fails because install.ps1 is not found (error 404), the newest release has no Windows installer yet. Then tell me: "This release of Thoth has no Windows installer yet. Use WSL 2 (it needs Windows 10 version 2004 or newer): open Ubuntu from the Start menu (if it is not installed, run wsl --install -d Ubuntu-24.04 in PowerShell as administrator first). In Ubuntu, install Claude Code with curl -fsSL https://claude.ai/install.sh | bash, run claude and log in once. Then paste this prompt there again." Then stop.
   On Windows a new install can take 20 minutes (it also installs Node.js, Git for Windows and Python 3 when they are missing; Windows may ask for administrator rights for Git: tell me when the install waits for that): run it as a background command and read its output when it ends. It adds the tasks ThothServer and ThothBrain, which start Thoth when I sign in to Windows, and "Thoth" in the Start menu, which opens the panel in its own window.
   If the install stops and names commands to run first, run them, then run the install again. If sudo asks for a password, ask me to run the command and wait.
   Then run thoth doctor --json again. If thoth is still not found, use ~/.local/bin/thoth.
${values}
${join}
   - Exit code 0: done. Go to step 5.
   - Exit code 6: it waits for my Approve. Tell me the confirmation digits it printed and: "In Thoth on any of your other computers, check that the join request at the top of the sidebar (or in Settings > Change the brain…) shows the same digits, then choose Approve." Then stop and wait for my answer. When I say it is done, run the same command again.
   - Another exit code: show me the FAILED line. If it names a thoth command, run that command, then the same setup command again. Ask me before anything else.
5. Keep it on (a setting of this computer). Do nothing in this step before I answer.
   macOS: ask me: "Keep this Mac on all the time? It then stays on even with the lid closed and on battery; the display may still turn off. A closed laptop in a bag stays awake and can get warm. This changes its power settings and needs your Mac password once."
   If I say yes: run thoth always-on. If it says it needs a terminal for the password, tell me to open the Terminal app and run the same command there, and wait for my answer.
   Windows: ask me: "Keep this PC on all the time? It then does not sleep, on AC power and on battery, also with the lid closed; the display may still turn off. This changes the power settings (in WSL it also adds a Windows task that keeps WSL running). It may need administrator rights."
   If I say yes: run thoth always-on. If it prints commands for an administrator, show them to me, tell me to run them in PowerShell as administrator, and wait for my answer. If I say no, tell me: "Thoth stops when Windows sleeps (in WSL: also when WSL stops)."
   Windows without WSL: also tell me: "Thoth starts when you sign in to Windows. After a restart of the PC, sign in once."
   macOS and Windows: then run thoth always-on --status. Tell me: "To undo it later, run: thoth always-on --undo"
   Linux: Thoth does not change power settings on Linux. Ask me: "Keep Thoth running after logout and after a restart? This adds systemd user services."
   If I say yes: run thoth services install. If it names a sudo command, ask me to run it and wait. Tell me: "Make sure this computer does not sleep (in its system settings). To undo it later, run: thoth services uninstall"
6. Check. Run: thoth doctor --json
   For each check with "ok": false, do what its "fix" field says (ask me first when the fix needs me), then run thoth doctor --json again.
7. Report to me in at most 7 short lines: the system, the name, the cloud brain, keep it on (on, off or skipped), and each check that is not ok with its fix.
Never print, save or repeat a token, a code or a first-device link.`;
}

function zh(o: PromptOptions, filled: boolean): string {
  const values = filled
    ? `3. 用下面的值，不要再问我：
   云端 brain：${o.hub ?? ''}；名字：${o.name ?? ''}；一次性代码：${o.join ?? ''}（只能用一次，15 分钟内有效）。`
    : `3. 问我："你的云端 brain 地址是什么（https://...）？你任何一台电脑上的 Thoth 都在 Settings（侧边栏左下角）里显示它。" 然后等我回答。
   如果这是我的第一台电脑，我可能给你服务器打印的首台设备链接（ccbrain://...#code=...）。它是一次性密钥：只放在命令里，不要向我复述。先告诉我：这段对话会保存在这台电脑上（Claude Code 的历史记录里），所以链接也会存在那里。
   也可以问我这台电脑的短名字（小写字母、数字和 -）。不给的话，Thoth 用主机名。`;
  const join = filled
    ? `4. 加入。运行：thoth setup --hub ${o.hub ?? ''} --join ${o.join ?? ''} --name ${o.name ?? ''}`
    : `4. 加入。运行：thoth setup --hub <地址> [--name <名字>]
   如果给的是首台设备链接：thoth setup --connect '<首台设备链接>' [--name <名字>]`;
  return `把这台电脑配置成我的 Thoth（https://thoth.build）里的一台电脑。支持 macOS、Linux，以及 Windows 10（1809 或更新版本）和 Windows 11。
每一步都由你在这个终端里运行，并读它的输出。需要我的时候，问我，等我回答。不要用 sleep 或循环来等待。

1. 只对 Windows 和 WSL（/proc/version 含有 "microsoft" 时，这个终端在 WSL 里）。macOS，或不是 WSL 的 Linux，直接进入第 2 步。在 Windows 上，Thoth 直接在 Windows 里运行，不需要 WSL。这段 prompt 里的命令用 Bash（Git Bash）运行，不要用 PowerShell，除非那一步写明用 PowerShell。
   如果这个终端在 WSL 里，就把 Thoth 装在 WSL 2 里：做 a 和 b，第 2 步用 Linux 的命令，第 5 步用 Windows 的部分。需要 root 的命令不用密码：wsl.exe -d "$WSL_DISTRO_NAME" -u root --exec bash -lc '<命令>'。不要自己运行 wsl --shutdown（它也会关掉这个终端）：告诉我在 PowerShell 里运行它，重新打开 Ubuntu，再粘贴一次这段 prompt，然后停下。
   a. 运行：systemctl --user show-environment
      如果失败，说明 systemd 没有开：用 root 在 /etc/wsl.conf 里加上两行 [boot] 和 systemd=true，然后需要 wsl --shutdown（见上面）。
   b. 用 root 运行：apt-get update && apt-get install -y curl   （安装程序的包自带 tmux、Python 3 和 Node.js）
2. 安装。运行：thoth doctor --json
   如果找不到这个命令，或者它没有输出 JSON，就安装 Thoth。
   macOS、Linux 和 WSL：curl -fsSL ${o.install} | bash
   Windows：powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${ps1(o)} | iex"
   如果 Windows 的命令因为找不到 install.ps1（404 错误）而失败，说明最新的发布版还没有 Windows 安装程序。这时告诉我："这个版本的 Thoth 还没有 Windows 安装程序。请改用 WSL 2（需要 Windows 10 2004 或更新版本）：从开始菜单打开 Ubuntu（没有安装的话，先用管理员身份在 PowerShell 里运行 wsl --install -d Ubuntu-24.04）。在 Ubuntu 里用 curl -fsSL https://claude.ai/install.sh | bash 安装 Claude Code，运行 claude 并登录一次。然后在那里再粘贴一次这段 prompt。" 然后停下。
   在 Windows 上全新安装可能要 20 分钟（缺少 Node.js、Git for Windows、Python 3 时会装上；安装 Git 时 Windows 可能要求管理员权限：安装在等这个时告诉我）：把它作为后台命令运行，结束后再读输出。它会添加计划任务 ThothServer 和 ThothBrain（我登录 Windows 时启动 Thoth），并在开始菜单添加 "Thoth"（在独立窗口里打开面板）。
   如果安装停下来，并给出要先运行的命令，就运行它们，再重新安装。如果 sudo 要密码，就请我运行那条命令，等我回答。
   然后再运行 thoth doctor --json。如果还是找不到 thoth，用 ~/.local/bin/thoth。
${values}
${join}
   - 退出码 0：完成。进入第 5 步。
   - 退出码 6：在等我点 Approve。告诉我它打印的确认数字（Confirmation digits），并说："请在你另外任何一台电脑的 Thoth 里，看侧边栏顶部的加入请求（或 Settings > Change the brain… 里）显示的数字是否相同，相同再选择 Approve。" 然后停下，等我回答。我说好了以后，再运行同一条命令。
   - 其他退出码：把 FAILED 那一行给我看。如果它给出一条 thoth 命令，就运行它，再运行同一条 setup 命令。别的事先问我。
5. 保持常开（这是这台电脑自己的设置）。这一步在我回答之前什么都不要做。
   macOS：问我："让这台 Mac 一直保持运行吗？合上盖子、用电池时也不睡眠；屏幕仍可以关。合盖的笔记本放在包里也不会睡眠，可能发热。这会改电源设置，需要输入一次 Mac 密码。"
   如果我说是：运行 thoth always-on。如果它说输入密码需要终端，就告诉我打开"终端" app，在那里运行同一条命令，然后等我回答。
   Windows：问我："让这台电脑一直保持运行吗？接电源和用电池时都不睡眠，合上盖子也一样；屏幕仍可以关。这会改电源设置（在 WSL 里还会添加一个让 WSL 一直运行的 Windows 计划任务），可能需要管理员权限。"
   如果我说是：运行 thoth always-on。如果它给出要由管理员运行的命令，就把命令给我看，告诉我用管理员身份在 PowerShell 里运行，然后等我回答。如果我说否，告诉我："Windows 睡眠时，Thoth 也会停止（在 WSL 里：WSL 停止时也会）。"
   不用 WSL 的 Windows：还要告诉我："Thoth 在你登录 Windows 时启动。电脑重启以后，请登录一次。"
   macOS 和 Windows：然后运行 thoth always-on --status。告诉我："以后要撤销，运行：thoth always-on --undo"
   Linux：Thoth 在 Linux 上不改电源设置。问我："注销和重启以后也让 Thoth 继续运行吗？这会添加 systemd 用户服务。"
   如果我说是：运行 thoth services install。如果它给出一条 sudo 命令，就请我运行，等我回答。告诉我："请确认这台电脑不会睡眠（在系统设置里）。以后要撤销，运行：thoth services uninstall"
6. 自检。运行：thoth doctor --json
   每一项 "ok": false 的检查，照它的 "fix" 字段去做（需要我的时候先问我），然后再运行 thoth doctor --json。
7. 用最多 7 行短句向我报告：系统、名字、云端 brain、常开（开、关或跳过），以及每一项没通过的检查和它的修法。
不要打印、保存或复述任何 token、代码或首台设备链接。`;
}

export function setupPrompt(lang: PromptLang, o: PromptOptions): string {
  const filled = [o.hub, o.join, o.name].every((v) => (v ?? '') !== '');
  return lang === 'zh' ? zh(o, filled) : en(o, filled);
}

export function panelPrompt(r: { hub: string; code: string; device: string }): string {
  if (!/^[A-Za-z\d-]{4,64}$/.test(r.code) || !/^[a-z\d][a-z\d-]{0,30}$/.test(r.device)) return '';
  return setupPrompt('en', { install: PANEL_INSTALL, hub: r.hub, join: r.code, name: r.device });
}
