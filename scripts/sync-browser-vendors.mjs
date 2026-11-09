import { copyFile, mkdir } from "node:fs/promises";
const root = new URL("../", import.meta.url);
await mkdir(new URL("public/vendor/", root), { recursive: true });
for (const [from, to] of [
  ["node_modules/marked/lib/marked.umd.js", "marked.js"],
  ["node_modules/dompurify/dist/purify.min.js", "purify.js"],
  ["node_modules/marked/LICENSE", "marked-LICENSE.md"],
  ["node_modules/dompurify/LICENSE", "dompurify-LICENSE"],
  ["node_modules/@highlightjs/cdn-assets/highlight.min.js", "highlight.js"],
  ["node_modules/@highlightjs/cdn-assets/LICENSE", "highlight-LICENSE"],
  ["node_modules/@firecrawl/anydoc-wasm/anydoc_wasm.js", "anydoc_wasm.js"],
  ["node_modules/@firecrawl/anydoc-wasm/anydoc_wasm_bg.wasm", "anydoc_wasm_bg.wasm"],
  ["node_modules/@firecrawl/anydoc-wasm/LICENSE", "anydoc-LICENSE"],
]) await copyFile(new URL(from, root), new URL("public/vendor/" + to, root));
