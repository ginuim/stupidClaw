import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fromBufferPromise } from "yauzl";

export const TASK_BODY_LIMIT = 16 * 1024 * 1024;
const FILE_LIMIT = 8 * 1024 * 1024;
const MARKDOWN_LIMIT = 512 * 1024;
const ZIP_ENTRY_LIMIT = 1000;
const ZIP_BYTES_LIMIT = 32 * 1024 * 1024;
const WINDOWS_RESERVED = /(?:[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$))/i;
const ZIP_EXT = /\.zip$/i;
const DOCUMENT_EXT = /\.(docx?|docm|xlsx?|xlsm|xlsb|pptx?|pptm|ppsx?|ppsm|pot|odt|ods|odp|rtf|epub|csv|pdf|md|markdown)$/i;

export interface TaskAttachment {
  name: string;
  path: string;
  markdownPath?: string;
  extractedPath?: string;
}

export function parseAttachments(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 6) throw new Error("每条消息最多可带 6 个附件。");
  let total = 0;
  let markdownTotal = 0;
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object") throw new Error("附件格式无效。");
    const { name, data, markdown } = item as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || Buffer.byteLength(name) > 200 ||
        /[/\\<>:"|?*\u0000-\u001f\u007f]/u.test(name)) throw new Error("附件文件名无效。");
    const existingMarkdown = /\.(md|markdown)$/i.test(name);
    if (typeof data !== "string" || !data || data.length % 4 !== 0 ||
        /[^A-Za-z0-9+/=]/.test(data)) throw new Error("附件内容无效。");
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.toString("base64") !== data) throw new Error("附件内容无效。");
    total += bytes.length;
    if (total > FILE_LIMIT) throw new Error("附件原件合计不能超过 8 MB。");
    if (!existingMarkdown && DOCUMENT_EXT.test(name)) {
      if (typeof markdown !== "string") throw new Error("文档缺少转换后的 Markdown。");
      const size = Buffer.byteLength(markdown);
      markdownTotal += size;
      if (size > MARKDOWN_LIMIT || markdownTotal > 4 * MARKDOWN_LIMIT) {
        throw new Error("转换后的 Markdown 超过单份 512 KB 或合计 2 MB。");
      }
      return { name, bytes, markdown };
    }
    return { name, bytes };
  });
}

export class InvalidZipError extends Error {}

async function extractZip(bytes: Buffer, directory: string, budget: { entries: number; bytes: number }) {
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true });
  try {
    budget.entries -= zip.entryCount;
    if (budget.entries < 0) throw new Error("ZIP 条目合计不能超过 1,000 个。");
    await fs.mkdir(directory, { mode: 0o700 });
    for await (const entry of zip.eachEntry()) {
      const isDirectory = entry.fileName.endsWith("/");
      const name = isDirectory ? entry.fileName.slice(0, -1) : entry.fileName;
      const parts = name.split("/");
      // yauzl also rejects absolute paths and parent traversal before yielding.
      if (parts.length > 32 || parts.some((part) =>
        !part || part === "." || part === ".." || /[<>:"|?*\u0000-\u001f\u007f]/u.test(part) ||
        (process.platform === "win32" && WINDOWS_RESERVED.test(part))
      )) throw new Error("ZIP 包含无效路径。");
      if (entry.isEncrypted() || ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
        throw new Error("ZIP 包含加密条目或符号链接。");
      }
      budget.bytes -= entry.uncompressedSize;
      if (budget.bytes < 0) throw new Error("ZIP 展开后合计不能超过 32 MB。");
      const target = path.join(directory, ...parts);
      if (isDirectory) {
        await fs.mkdir(target, { recursive: true, mode: 0o700 });
        continue;
      }
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target, { flags: "wx", mode: 0o600 }));
    }
  } finally {
    zip.close();
  }
}

export async function saveAttachments(workspace: string, files: ReturnType<typeof parseAttachments>) {
  await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
  const base = await fs.realpath(workspace);
  const root = path.join(base, "tmp-uploads");
  await fs.mkdir(root, { mode: 0o700 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (await fs.realpath(root) !== root) throw new Error("上传目录不可访问。");
  const directory = await fs.mkdtemp(path.join(root, "message-"));
  const cleanup = () => fs.rm(directory, { force: true, recursive: true });
  try {
    const attachments: TaskAttachment[] = [];
    const zipBudget = { entries: ZIP_ENTRY_LIMIT, bytes: ZIP_BYTES_LIMIT };
    for (const [index, file] of files.entries()) {
      const filename = path.join(directory, `${index + 1}-${file.name}`);
      await fs.writeFile(filename, file.bytes, { mode: 0o600, flag: "wx" });
      const relative = (target: string) => path.relative(base, target).split(path.sep).join("/");
      const attachment: TaskAttachment = { name: file.name, path: relative(filename) };
      if (file.markdown !== undefined) {
        await fs.writeFile(filename + ".md", file.markdown, { mode: 0o600, flag: "wx" });
        attachment.markdownPath = relative(filename + ".md");
      }
      if (ZIP_EXT.test(file.name)) {
        const extracted = path.join(directory, `zip-${index + 1}`);
        try {
          await extractZip(file.bytes, extracted, zipBudget);
        } catch (error) {
          if (["EACCES", "EPERM", "ENOSPC", "EIO", "EROFS", "EMFILE", "ENFILE"].includes(
            (error as NodeJS.ErrnoException).code ?? ""
          )) throw error;
          const reason = error instanceof Error && error.message.startsWith("ZIP ")
            ? error.message : "ZIP 损坏或包含不支持的条目。";
          throw new InvalidZipError(`${file.name}：${reason}`);
        }
        attachment.extractedPath = relative(extracted);
      }
      attachments.push(attachment);
    }
    return { attachments, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
