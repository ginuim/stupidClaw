import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveSafePath } from "./workspace-path.js";

/**
 * 附件目录：工具读到的图片等二进制内容落到这里，历史里只留路径引用。
 * 放在 AI 工作区内，后续会话可以用 read 工具按路径重新读取。
 */
export const ATTACHMENT_DIR = "workspace/.attachments";
/** 单张图片落盘上限，超过不写盘（避免一次工具调用把磁盘占满） */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface SavedAttachment {
  /** 相对 .stupidClaw 根目录的路径，历史与工具摘要里存这个引用 */
  path: string;
  mimeType: string;
  bytes: number;
}

const MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg"
};

const DATA_IMAGE_URL =
  /data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi;

function dateDir(ts: string | Date | undefined): string {
  const date = ts === undefined ? new Date() : ts instanceof Date ? ts : new Date(ts);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = safe.getUTCFullYear();
  const month = String(safe.getUTCMonth() + 1).padStart(2, "0");
  const day = String(safe.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function extensionFor(mimeType: string): string {
  return MIME_EXTENSION[mimeType.toLowerCase()] ?? "bin";
}

function decodeBase64(data: string): Buffer | null {
  const trimmed = data.trim();
  if (!trimmed) {
    return null;
  }
  // 兼容 data URL 形式
  const payload = trimmed.startsWith("data:") ? trimmed.slice(trimmed.indexOf(",") + 1) : trimmed;
  const cleaned = payload.replace(/\s+/g, "");
  if (!cleaned) {
    return null;
  }
  try {
    const buffer = Buffer.from(cleaned, "base64");
    return buffer.length > 0 ? buffer : null;
  } catch {
    return null;
  }
}

/**
 * 把一张 base64 图片写到附件目录，按内容哈希去重。
 * 返回历史里使用的路径引用；数据缺失、超限或损坏时返回 null。
 */
export function saveAttachment(
  data: string,
  mimeType: string,
  ts?: string | Date
): SavedAttachment | null {
  const buffer = decodeBase64(data);
  if (!buffer || buffer.length > MAX_ATTACHMENT_BYTES) {
    return null;
  }
  const mime = mimeType.trim() || "image/jpeg";
  const hash = crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 16);
  const relativePath = `${ATTACHMENT_DIR}/${dateDir(ts)}/${hash}.${extensionFor(mime)}`;
  const absolutePath = resolveSafePath(relativePath);
  try {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    if (!fs.existsSync(absolutePath)) {
      fs.writeFileSync(absolutePath, buffer);
    }
  } catch (error) {
    console.error(
      `[error] save attachment failed: ${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
  return { path: relativePath, mimeType: mime, bytes: buffer.length };
}

function replaceDataUrls(
  text: string,
  ts: string | Date | undefined,
  remember: (saved: SavedAttachment) => void
): string {
  if (!text.includes("data:image/")) {
    return text;
  }
  return text.replace(DATA_IMAGE_URL, (match: string, mimeType: string, data: string) => {
    const saved = saveAttachment(data, mimeType, ts);
    if (!saved) {
      return "[图片: 未写入磁盘（数据损坏或过大）]";
    }
    remember(saved);
    return `[图片: ${saved.path}]`;
  });
}

/**
 * 递归扫描工具结果，把 image block 里的 base64 换成路径引用。
 * 返回新对象（不修改入参）和本次落盘的附件列表。
 */
export function extractAttachments(
  value: unknown,
  ts?: string | Date,
  options: { maxBytes?: number } = {}
): { value: unknown; attachments: SavedAttachment[] } {
  const attachments: SavedAttachment[] = [];
  const seen = new Set<string>();
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_BYTES;

  const remember = (saved: SavedAttachment): void => {
    if (!seen.has(saved.path)) {
      seen.add(saved.path);
      attachments.push(saved);
    }
  };

  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 20) {
      return node;
    }
    if (typeof node === "string") {
      return replaceDataUrls(node, ts, remember);
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, depth + 1));
    }
    if (!node || typeof node !== "object") {
      return node;
    }

    const record = node as Record<string, unknown>;
    if (record.type === "image") {
      const rawData =
        typeof record.data === "string"
          ? record.data
          : typeof record.base64 === "string"
            ? record.base64
            : "";
      const declaredMime =
        typeof record.mimeType === "string" && record.mimeType.trim()
          ? record.mimeType
          : "image/jpeg";
      const buffer = rawData ? decodeBase64(rawData) : null;
      if (!buffer || buffer.length > maxBytes) {
        return {
          type: "image",
          mimeType: declaredMime,
          omitted: true,
          note: buffer ? `图片过大（${buffer.length} 字节），未写入历史` : "图片数据缺失，未写入历史"
        };
      }
      const saved = saveAttachment(rawData, declaredMime, ts);
      if (saved) {
        remember(saved);
        return {
          type: "image",
          path: saved.path,
          mimeType: saved.mimeType,
          bytes: saved.bytes
        };
      }
      return {
        type: "image",
        mimeType: declaredMime,
        omitted: true,
        note: "图片写入磁盘失败"
      };
    }

    const next: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      next[key] = walk(child, depth + 1);
    }
    return next;
  };

  return { value: walk(value, 0), attachments };
}
