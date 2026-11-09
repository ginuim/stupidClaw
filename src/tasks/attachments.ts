import fs from "node:fs/promises";
import path from "node:path";

export const TASK_BODY_LIMIT = 16 * 1024 * 1024;
const FILE_LIMIT = 8 * 1024 * 1024;
const MARKDOWN_LIMIT = 512 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const DOCUMENT_EXT = /\.(docx?|docm|xlsx?|xlsm|xlsb|pptx?|pptm|ppsx?|ppsm|pot|odt|ods|odp|rtf|epub|csv|pdf|md|markdown)$/i;

export interface TaskAttachment {
  name: string;
  path: string;
  markdownPath?: string;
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
    const image = IMAGE_EXT.test(name);
    const existingMarkdown = /\.(md|markdown)$/i.test(name);
    if (!image && !DOCUMENT_EXT.test(name)) throw new Error("不支持此附件格式。");
    if (typeof data !== "string" || !data || data.length % 4 !== 0 ||
        /[^A-Za-z0-9+/=]/.test(data)) throw new Error("附件内容无效。");
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.toString("base64") !== data) throw new Error("附件内容无效。");
    total += bytes.length;
    if (total > FILE_LIMIT) throw new Error("附件原件合计不能超过 8 MB。");
    if (!image && !existingMarkdown) {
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
    for (const [index, file] of files.entries()) {
      const filename = path.join(directory, `${index + 1}-${file.name}`);
      await fs.writeFile(filename, file.bytes, { mode: 0o600, flag: "wx" });
      const relative = (target: string) => path.relative(base, target).split(path.sep).join("/");
      const attachment: TaskAttachment = { name: file.name, path: relative(filename) };
      if (file.markdown !== undefined) {
        await fs.writeFile(filename + ".md", file.markdown, { mode: 0o600, flag: "wx" });
        attachment.markdownPath = relative(filename + ".md");
      }
      attachments.push(attachment);
    }
    return { attachments, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
