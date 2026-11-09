import init, { toMarkdownBytes } from "/vendor/anydoc_wasm.js";

let ready;
self.onmessage = async ({ data: file }) => {
  try {
    ready ??= init().catch((error) => { ready = undefined; throw error; });
    await ready;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const markdown = toMarkdownBytes(bytes, /\.csv$/i.test(file.name) ? "csv" : undefined);
    if (new TextEncoder().encode(markdown).length > 512 * 1024) {
      throw new Error("转换后的 Markdown 超过 512 KB");
    }
    self.postMessage({ markdown });
  } catch (error) {
    const message = error.code === "needsOcr" ? "扫描页需要 OCR" : error.message;
    self.postMessage({ error: message || "文档无法转换" });
  }
};
