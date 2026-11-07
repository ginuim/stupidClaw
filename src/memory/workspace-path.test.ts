import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  getStupidClawRootPath,
  resolveDataDir,
  resolveSafePath
} from "./workspace-path.js";

test("resolveSafePath: 合法相对路径会被解析到 .stupidClaw 下", () => {
  const resolved = resolveSafePath("history/2026-03-10.jsonl");
  const expected = path.resolve(process.cwd(), ".stupidClaw", "history", "2026-03-10.jsonl");

  assert.equal(resolved, expected);
  assert.ok(resolved.startsWith(getStupidClawRootPath()));
});

test("resolveSafePath: 拒绝路径穿越 ..", () => {
  assert.throws(
    () => resolveSafePath("../src/index.ts"),
    /不允许路径穿越/
  );
});

test("resolveSafePath: 拒绝绝对路径", () => {
  assert.throws(() => resolveSafePath("/tmp/evil.txt"), /不允许绝对路径/);
});

test("resolveSafePath: 拒绝空路径", () => {
  assert.throws(() => resolveSafePath(""), /路径不能为空/);
  assert.throws(() => resolveSafePath("   "), /路径不能为空/);
});

test("resolveDataDir: 未配置时默认 <cwd>/.stupidClaw", () => {
  assert.equal(resolveDataDir(undefined, "/tmp/app", "/Users/me"), "/tmp/app/.stupidClaw");
  assert.equal(resolveDataDir("   ", "/tmp/app", "/Users/me"), "/tmp/app/.stupidClaw");
});

test("resolveDataDir: 相对路径按 cwd 解析", () => {
  assert.equal(
    resolveDataDir("data/family1", "/tmp/app", "/Users/me"),
    path.resolve("/tmp/app", "data/family1")
  );
});

test("resolveDataDir: 绝对路径原样使用", () => {
  assert.equal(
    resolveDataDir("/Users/me/stupidclaw-data", "/tmp/app", "/Users/me"),
    path.resolve("/Users/me/stupidclaw-data")
  );
});

test("resolveDataDir: 支持 ~ 展开", () => {
  assert.equal(
    resolveDataDir("~/stupidclaw/family1", "/tmp/app", "/Users/me"),
    path.resolve("/Users/me/stupidclaw/family1")
  );
  assert.equal(resolveDataDir("~", "/tmp/app", "/Users/me"), path.resolve("/Users/me"));
});

test("getStupidClawRootPath / resolveSafePath 跟随 STUPID_DATA_DIR", () => {
  const previous = process.env.STUPID_DATA_DIR;
  process.env.STUPID_DATA_DIR = "/tmp/stupidclaw-family1";
  try {
    assert.equal(getStupidClawRootPath(), path.resolve("/tmp/stupidclaw-family1"));
    assert.equal(
      resolveSafePath("history/2026-03-10.jsonl"),
      path.resolve("/tmp/stupidclaw-family1/history/2026-03-10.jsonl")
    );
  } finally {
    if (previous === undefined) {
      delete process.env.STUPID_DATA_DIR;
    } else {
      process.env.STUPID_DATA_DIR = previous;
    }
  }
});
