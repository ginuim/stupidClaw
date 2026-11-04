import test from "node:test";
import assert from "node:assert/strict";
import { normalizeModelError, PROVIDER_ENV_KEY_MAP } from "./model-errors.js";

function withStupidModel<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env.STUPID_MODEL;
  if (value === undefined) {
    delete process.env.STUPID_MODEL;
  } else {
    process.env.STUPID_MODEL = value;
  }
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      delete process.env.STUPID_MODEL;
    } else {
      process.env.STUPID_MODEL = previous;
    }
  }
}

test("上下文超限错误：归一化为人话提示且指向 query_history", () => {
  const original = new Error("invalid params, context window exceeds limit (2013)");
  const normalized = normalizeModelError(original);

  assert.ok(normalized instanceof Error);
  assert.notEqual(normalized, original, "应返回新的错误对象");
  assert.ok(normalized.message.includes("上下文"), normalized.message);
  assert.ok(normalized.message.includes("query_history"), normalized.message);
  assert.ok(normalized.message.includes("原始错误"), normalized.message);
  assert.ok(
    normalized.message.includes("context window exceeds limit"),
    "应保留原始错误信息"
  );
});

test("上下文超限错误：各家措辞都能识别", () => {
  const phrases = [
    "maximum context length is 128000 tokens",
    "too many tokens in request",
    "prompt is too long for this model",
    "This request exceeds limit of 200000",
    "context length exceeded"
  ];

  for (const phrase of phrases) {
    const normalized = normalizeModelError(new Error(phrase));
    assert.ok(
      normalized.message.includes("上下文"),
      `${phrase} => ${normalized.message}`
    );
  }
});

test("上下文超限判断优先于 API key 判断", () => {
  const normalized = normalizeModelError(
    new Error("No API key found for deepseek: context window exceeds limit")
  );

  assert.ok(normalized.message.includes("上下文"));
  assert.ok(!normalized.message.includes("DEEPSEEK_API_KEY"));
});

test("上下文超限错误：原始 message 超长时截到 300 字以内", () => {
  const longMessage = `context window exceeds limit ${"x".repeat(600)}`;
  const normalized = normalizeModelError(new Error(longMessage));

  assert.ok(
    normalized.message.includes("…"),
    "截断后应带省略号"
  );
  assert.ok(
    normalized.message.length < longMessage.length,
    "归一化后的提示不应比原始错误更长"
  );
});

test("API key 缺失：提示对应 provider 的环境变量", () => {
  const cases: Array<[string, string]> = [
    ["deepseek", "DEEPSEEK_API_KEY"],
    ["kimi", "MOONSHOT_API_KEY"],
    ["dashscope", "DASHSCOPE_API_KEY"],
    ["bigmodel", "ZHIPU_API_KEY"]
  ];

  for (const [provider, expectedKey] of cases) {
    withStupidModel(`${provider}:some-model`, () => {
      const normalized = normalizeModelError(
        new Error(`No API key found for ${provider}`)
      );
      assert.ok(
        normalized.message.includes(expectedKey),
        `${provider} => ${normalized.message}`
      );
      assert.ok(normalized.message.includes(provider));
    });
  }
});

test("API key 缺失：deepseek + deepseek:deepseek-flash 场景保持原行为", () => {
  withStupidModel("deepseek:deepseek-flash", () => {
    const normalized = normalizeModelError(
      new Error("No API key found for deepseek")
    );

    assert.ok(normalized.message.includes("DEEPSEEK_API_KEY"), normalized.message);
    assert.ok(normalized.message.includes("deepseek"), normalized.message);
  });
});

test("API key 缺失：未配置 STUPID_MODEL 时也能给出环境变量提示", () => {
  withStupidModel(undefined, () => {
    const normalized = normalizeModelError(
      new Error("No API key found for dashscope")
    );

    assert.ok(normalized.message.includes("DASHSCOPE_API_KEY"), normalized.message);
  });
});

test("普通错误原样返回：Error 实例保持同一对象", () => {
  const original = new Error("network unreachable");
  const normalized = normalizeModelError(original);

  assert.equal(normalized, original);
  assert.equal(normalized.message, "network unreachable");
});

test("普通错误原样返回：非 Error 输入包成 Error", () => {
  const normalized = normalizeModelError("plain failure");

  assert.ok(normalized instanceof Error);
  assert.equal(normalized.message, "plain failure");
});

test("PROVIDER_ENV_KEY_MAP 仍导出常见 provider 映射", () => {
  assert.equal(PROVIDER_ENV_KEY_MAP.deepseek, "DEEPSEEK_API_KEY");
  assert.equal(PROVIDER_ENV_KEY_MAP.kimi, "MOONSHOT_API_KEY");
  assert.equal(PROVIDER_ENV_KEY_MAP.openai, "OPENAI_API_KEY");
});
