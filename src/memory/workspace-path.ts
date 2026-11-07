import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_DATA_DIR_NAME = ".stupidClaw";

/** 数据目录名（默认值），仅用于提示文案 */
export function getDefaultDataDirName(): string {
  return DEFAULT_DATA_DIR_NAME;
}

function expandHome(input: string, home: string): string {
  if (input === "~") {
    return home;
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(home, input.slice(2));
  }
  return input;
}

/**
 * 解析数据目录（history / workspace / skills / personas / cron_jobs.json / polling.lock）。
 *
 * 默认 `<cwd>/.stupidClaw`，可用 STUPID_DATA_DIR 覆盖：
 * - 相对路径按 cwd 解析（pm2 里就是 cwd 选项）
 * - 支持 `~` / `~/xxx`
 *
 * 注意：必须在 dotenv 加载之后调用（本模块刻意不做模块级缓存，避免在 .env
 * 生效前把路径固化下来）。
 */
export function resolveDataDir(
  configured: string | undefined = process.env.STUPID_DATA_DIR,
  cwd: string = process.cwd(),
  home: string = os.homedir()
): string {
  const trimmed = configured?.trim();
  if (!trimmed) {
    return path.resolve(cwd, DEFAULT_DATA_DIR_NAME);
  }
  return path.resolve(cwd, expandHome(trimmed, home));
}

function normalizeRelativePath(targetPath: string): string {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    throw new Error("路径不能为空。");
  }
  if (path.isAbsolute(trimmed)) {
    throw new Error("不允许绝对路径。");
  }

  const normalized = path.normalize(trimmed).replace(/\\/g, "/");
  if (!normalized || normalized === ".") {
    throw new Error("路径不能为空。");
  }

  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "..")) {
    throw new Error("不允许路径穿越（..）。");
  }

  return normalized;
}

export function getStupidClawRootPath(): string {
  return resolveDataDir();
}

export function resolveSafePath(targetPath: string): string {
  const normalized = normalizeRelativePath(targetPath);
  return path.resolve(getStupidClawRootPath(), normalized);
}

export function ensureWorkspaceDirs(): void {
  for (const dir of ["workspace", "history", "skills", "personas"]) {
    fs.mkdirSync(resolveSafePath(dir), { recursive: true });
  }
}
