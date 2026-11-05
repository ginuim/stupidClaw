import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

async function artifactRoot(workspace: string, id: string): Promise<string> {
  if (!(await fs.lstat(workspace)).isDirectory()) throw new Error("工作目录不可访问。");
  const base = await fs.realpath(workspace);
  const root = path.join(base, "artifacts", id);
  if (await fs.realpath(root) !== root) throw new Error("制品目录不可访问。");
  return root;
}

export async function listArtifacts(workspace: string, id: string) {
  const files: { path: string; size: number }[] = [];
  let root: string;
  try {
    root = await artifactRoot(workspace, id);
  } catch {
    return files;
  }
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > 8 || files.length >= 200) return;
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= 200) break;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory() && await fs.realpath(filename).catch(() => "") === filename) {
        await visit(filename, depth + 1);
      } else if (entry.isFile()) {
        const info = await fs.lstat(filename).catch(() => undefined);
        if (info?.isFile() && info.nlink === 1) {
          files.push({ path: path.relative(root, filename), size: info.size });
        }
      }
    }
  }
  await visit(root, 0);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function openArtifact(workspace: string, id: string, relative: string) {
  if (!relative || relative.includes("\\") || relative.includes("\0") ||
    relative.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("制品路径无效。");
  }
  const root = await artifactRoot(workspace, id);
  const filename = path.resolve(root, relative);
  if (!filename.startsWith(root + path.sep) || await fs.realpath(filename) !== filename) {
    throw new Error("制品路径无效。");
  }
  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error("制品路径无效。");
    return { file, size: info.size };
  } catch (error) {
    await file.close();
    throw error;
  }
}
