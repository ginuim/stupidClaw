import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

test("Markdown 图片任务路径解析，拒绝越界与外部协议", async () => {
  const source = await fs.readFile(new URL("../../public/tasks.js", import.meta.url), "utf8");
  const file = { taskId: "task-a", path: "article.md" };
  const asset = { taskId: "task-a", path: "output/chart.png", size: 100 };
  const context = vm.createContext({
    state: { artifactFiles: [asset, { ...asset, taskId: "task-b" }] },
    IMAGE_EXT: /\.png$/i, SVG_EXT: /\.svg$/i, MEDIA_PREVIEW_MAX: 1000,
    URL, fileFolder: (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "./",
    make: (tag: string, _: unknown, text: string) => ({ tag, text, style: {}, replaceWith() {} }),
    document: { createTextNode: (text: string) => ({ text }) },
    loadArtifactBlob: async () => ({ url: "blob:test" }),
  });
  vm.runInContext(source.slice(source.indexOf("function resolveArtifactPath("), source.indexOf("async function loadArtifactBlob(")), context);
  vm.runInContext(source.slice(source.indexOf("function resolveMarkdownImage("), source.indexOf("function hydrateMarkdownImage(")), context);
  context.file = file;
  assert.equal(vm.runInContext('resolveMarkdownImage(file, "task-a/output/chart.png").path', context), asset.path);
  assert.equal(vm.runInContext('resolveMarkdownImage(file, "output/chart.png").path', context), asset.path);
  for (const raw of ["javascript:alert(1)", "https://example.com/a.png", "//example.com/a.png", "task-b/output/chart.png", "../secret.png"]) {
    context.raw = raw;
    assert.equal(vm.runInContext("resolveMarkdownImage(file, raw)", context), null);
  }
});
