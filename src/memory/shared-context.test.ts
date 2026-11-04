import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SHARED_CONTEXT_KEY,
  resolveSessionKey,
  resolveSharedContextKey
} from "./shared-context.js";

test("resolveSharedContextKey：未设置时默认开启共享", () => {
  assert.equal(resolveSharedContextKey({}), DEFAULT_SHARED_CONTEXT_KEY);
  assert.equal(resolveSharedContextKey({ STUPID_SHARED_CONTEXT: "   " }), DEFAULT_SHARED_CONTEXT_KEY);
});

test("resolveSharedContextKey：显式开启值都映射到默认键", () => {
  for (const value of ["1", "true", "TRUE", "on", "yes"]) {
    assert.equal(
      resolveSharedContextKey({ STUPID_SHARED_CONTEXT: value }),
      DEFAULT_SHARED_CONTEXT_KEY,
      `value=${value}`
    );
  }
});

test("resolveSharedContextKey：关闭值返回 undefined", () => {
  for (const value of ["0", "off", "false", "no", "disabled", "OFF"]) {
    assert.equal(
      resolveSharedContextKey({ STUPID_SHARED_CONTEXT: value }),
      undefined,
      `value=${value}`
    );
  }
});

test("resolveSharedContextKey：自定义键原样返回", () => {
  assert.equal(resolveSharedContextKey({ STUPID_SHARED_CONTEXT: "tao" }), "tao");
  assert.equal(resolveSharedContextKey({ STUPID_SHARED_CONTEXT: "team-a" }), "team-a");
});

test("resolveSessionKey：显式 contextKey 优先于环境变量", () => {
  assert.equal(
    resolveSessionKey("telegram:123", "cron:123", { STUPID_SHARED_CONTEXT: "tao" }),
    "cron:123"
  );
});

test("resolveSessionKey：默认落到共享键，关闭时退回 chatId", () => {
  assert.equal(resolveSessionKey("telegram:123", undefined, {}), "owner");
  assert.equal(resolveSessionKey("web:abc", undefined, { STUPID_SHARED_CONTEXT: "tao" }), "tao");
  assert.equal(
    resolveSessionKey("web:abc", undefined, { STUPID_SHARED_CONTEXT: "0" }),
    "web:abc"
  );
});

test("resolveSessionKey：空白 contextKey 视为未提供", () => {
  assert.equal(resolveSessionKey("web:abc", "   ", { STUPID_SHARED_CONTEXT: "0" }), "web:abc");
});
