import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createBashToolDefinition, createLocalBashOperations } from "@earendil-works/pi-coding-agent";

const exec = promisify(execFile);

export function celestoDesktopConfig() {
  const name = process.env.STUPID_CELESTO_DESKTOP?.trim();
  if (!name) return undefined;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw new Error("STUPID_CELESTO_DESKTOP 必须是有效的本地 Celesto 实例名。");
  }
  return {
    name,
    cli: process.env.STUPID_CELESTO_CLI?.trim() || "celesto",
    key: process.env.STUPID_CELESTO_SSH_KEY?.trim() || path.join(homedir(), ".celesto", "keys", "id_ed25519")
  };
}

type Config = NonNullable<ReturnType<typeof celestoDesktopConfig>>;

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}

async function guestArgs(config: Config, command: string, seconds: number, signal?: AbortSignal) {
  const { stdout } = await exec(config.cli, ["computer", "info", "--local", "--json", config.name], {
    timeout: 3000, maxBuffer: 64 * 1024, signal
  });
  const vm = JSON.parse(stdout).data?.vm;
  const port = vm?.ssh_port;
  if (vm?.status !== "running" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Celesto 桌面未运行或没有本地 SSH 端口。");
  }
  return [
    "-n", "-T", "-F", "/dev/null", "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=3",
    "-o", "HostKeyAlias=veloce-celesto-" + config.name,
    "-o", "IdentitiesOnly=yes", "-i", config.key,
    "-p", String(port), "root@127.0.0.1",
    ["runuser", "-u", "agent", "--", "timeout", "--kill-after=1s", String(seconds), "bash", "-c", command].map(shellQuote).join(" ")
  ];
}

export function createCelestoBashTool(cwd: string, config: Config): ReturnType<typeof createBashToolDefinition> {
  const local = createLocalBashOperations();
  const bash = createBashToolDefinition(cwd, {
    exposeSessionEnvironment: false,
    operations: {
      async exec(command, directory, options) {
        const seconds = Math.max(1, Math.min(300, Math.ceil(options.timeout ?? 120)));
        if (currentLease() || inputPending) throw new Error("用户正在接管 Celesto 桌面，交还后才能运行此工具。");
        agentCommands += 1;
        try {
          const args = await guestArgs(config, "cd /workspace || exit; export DISPLAY=:99;\n" + command, seconds, options.signal);
          return await local.exec("exec " + ["ssh", ...args].map(shellQuote).join(" "), directory, {
            ...options,
            timeout: seconds + 5
          });
        } finally {
          agentCommands -= 1;
        }
      }
    }
  });
  return {
    ...bash,
    name: "celesto_bash",
    label: "Celesto Bash",
    description: "Run a command inside the configured Celesto Linux desktop (/workspace). Use shell commands here to read and write VM files. Host files are available through the regular tools. Timeout defaults to 120 seconds and is capped at 300 seconds."
  };
}

export function createCelestoPreview(config: Config) {
  let latest: { capturedAt: number; revision: number; image: Buffer } | undefined;
  let pending: Promise<Buffer> | undefined;
  return async function screenshot(): Promise<Buffer> {
    if (latest && latest.revision === desktopRevision && Date.now() - latest.capturedAt < (currentLease() ? 450 : 1800)) return latest.image;
    if (!pending) {
      const revision = desktopRevision;
      const command = "ffmpeg -nostdin -hide_banner -loglevel error -f x11grab -i :99.0 -frames:v 1 -vf 'scale=min(1280\\,iw):-2' -c:v mjpeg -q:v 6 -f image2pipe -";
      pending = guestArgs(config, command, 8).then((args) => exec("ssh", args, {
        timeout: 12_000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: "buffer"
      })).then(({ stdout: image }) => {
        if (image[0] !== 0xff || image[1] !== 0xd8 ||
            image.at(-2) !== 0xff || image.at(-1) !== 0xd9) {
          throw new Error("虚拟机没有返回有效的 JPEG。");
        }
        latest = { capturedAt: Date.now(), revision, image };
        return image;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  };
}

export class DesktopControlError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const LEASE_MS = 15_000;
let lease: { id: string; expires: number } | undefined;
let inputPending = false;
let agentCommands = 0;
let desktopRevision = 0;

function currentLease() {
  return lease && lease.expires > Date.now() ? lease : undefined;
}

export async function controlCelestoDesktop(config: Config, request: unknown) {
  const body = request as { action?: unknown; lease?: unknown; events?: unknown } | null;
  if (body?.action === "acquire") {
    if (currentLease() || inputPending) throw new DesktopControlError(409, "桌面正在被接管，请稍后再试。");
    if (agentCommands) throw new DesktopControlError(409, "Agent 正在执行桌面命令，请等它结束后再接管。");
    // Reserve the lease before checking the guest so two clients cannot both acquire it.
    const reserved = lease = { id: randomUUID(), expires: Date.now() + LEASE_MS };
    try {
      await runDesktopCommand(config, "xdotool getdisplaygeometry");
    } catch (error) {
      if (lease === reserved) lease = undefined;
      throw error;
    }
    reserved.expires = Date.now() + LEASE_MS;
    return { lease: reserved.id };
  }

  const current = currentLease();
  if (body?.action === "restart-browser" || body?.action === "restart-window-manager") {
    if (inputPending || agentCommands || (current && current.id !== body.lease)) {
      throw new DesktopControlError(409, "桌面正在使用，请等待当前操作完成。");
    }
    inputPending = true;
    try {
      const command = body.action === "restart-browser" ? restartChromium : "openbox --restart";
      await runDesktopCommand(config, command, 15);
      return { restarted: true };
    } finally {
      inputPending = false;
      desktopRevision += 1;
    }
  }
  if (!current || current.id !== body?.lease) {
    throw new DesktopControlError(409, "接管已结束，请重新接管。");
  }
  if (body.action === "release") {
    lease = undefined;
    return { released: true };
  }
  if (body.action === "renew") {
    current.expires = Date.now() + LEASE_MS;
    return { renewed: true };
  }
  if (body.action !== "input" || !Array.isArray(body.events) || !body.events.length || body.events.length > 16) {
    throw new DesktopControlError(400, "桌面输入格式无效。");
  }
  const commands = body.events.map(inputCommand);
  if (inputPending) throw new DesktopControlError(409, "上一次输入仍在执行。");
  current.expires = Date.now() + LEASE_MS;
  inputPending = true;
  try {
    await runDesktopCommand(config, [
      "set -e",
      'geometry=$(xdotool getdisplaygeometry); read -r width height <<< "$geometry"',
      ...commands
    ].join("\n"));
    return { applied: true };
  } finally {
    desktopRevision += 1;
    inputPending = false;
  }
}

async function runDesktopCommand(config: Config, command: string, seconds = 6) {
  try {
    const args = await guestArgs(config, "export DISPLAY=:99;\n" + command, seconds);
    await exec("ssh", args, { timeout: (seconds + 2) * 1000, maxBuffer: 64 * 1024 });
  } catch {
    throw new DesktopControlError(503, "桌面操作失败，请检查 Celesto 图形会话是否正常。");
  }
}

// Restart only Celesto's managed Chromium as the guest desktop user.
const restartChromium = `python3 - <<'PY'
import os
from pathlib import Path
import signal
import subprocess
import time

home = Path.home()
profile = home / ".veloce-browser"
args = [
    "/usr/bin/chromium", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9223",
    "--user-data-dir=" + str(profile), "--window-size=1280,720",
]
for process in Path("/proc").iterdir():
    if not process.name.isdecimal():
        continue
    try:
        if process.stat().st_uid != os.getuid() or (process / "exe").resolve().name != "chromium":
            continue
        original = os.fsdecode((process / "cmdline").read_bytes()).split(chr(0))
        if "--remote-debugging-port=9223" not in original or any(a.startswith("--type=") for a in original):
            continue
        args = ["/usr/bin/chromium", *(a for a in original[1:] if a.startswith("--"))]
        pid = int(process.name)
        os.kill(pid, signal.SIGTERM)
        for _ in range(40):
            stat = (process / "stat")
            if not stat.exists() or stat.read_text().rsplit(") ", 1)[-1].startswith("Z "):
                break
            time.sleep(0.1)
        else:
            raise SystemExit("Chromium did not exit")
        break
    except ProcessLookupError:
        break
    except (FileNotFoundError, PermissionError):
        continue

if "--restore-last-session" not in args:
    args.append("--restore-last-session")
browser = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, start_new_session=True)
time.sleep(0.8)
if browser.poll() not in (None, 0):
    raise SystemExit("Chromium did not start")
PY`;

function inputCommand(value: unknown): string {
  const event = value as Record<string, unknown> | null;
  if (!event || typeof event !== "object") throw new DesktopControlError(400, "无效的桌面输入。");
  if (event.type === "key" && typeof event.key === "string" && validKey(event.key)) {
    return "xdotool key --clearmodifiers " + shellQuote(event.key);
  }
  const point = (x: unknown, y: unknown) => {
    if (typeof x !== "number" || typeof y !== "number" ||
        !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000) {
      throw new DesktopControlError(400, "无效的桌面坐标。");
    }
    return `mousemove $((${x} * (width - 1) / 10000)) $((${y} * (height - 1) / 10000))`;
  };
  const start = point(event.x, event.y);
  if (event.type === "click" && (event.button === 1 || event.button === 2 || event.button === 3)) {
    const count = event.count === 2 && event.button === 1 ? 2 : 1;
    return `xdotool ${start} click --repeat ${count} --delay 65 ${event.button}`;
  }
  if (event.type === "drag") {
    const end = point(event.endX, event.endY);
    // A single command owns the press and release, even if the browser leaves.
    return `xdotool ${start} mousedown 1 sleep 0.08 ${end} sleep 0.08 mouseup 1 || { xdotool mouseup 1; exit 1; }`;
  }
  if (event.type === "scroll" && typeof event.steps === "number" &&
      Number.isInteger(event.steps) && event.steps !== 0 && Math.abs(event.steps) <= 8) {
    return `xdotool ${start} click --repeat ${Math.abs(event.steps)} ${event.steps < 0 ? 4 : 5}`;
  }
  throw new DesktopControlError(400, "不支持的桌面输入。");
}

function validKey(value: string) {
  return /^(?:(?:ctrl|alt|shift|super)\+){0,4}(?:[a-zA-Z0-9]|U[0-9a-fA-F]{4,6}|Return|BackSpace|Tab|Escape|Delete|Insert|Home|End|Left|Right|Up|Down|Page_Up|Page_Down|space|F(?:[1-9]|1[0-2]))$/.test(value);
}
