import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chat, getModelCatalog, type ChatProgress, type Steer } from "./engine.js";
import { parseModelConfig } from "./model-config.js";

test("模型配置拒绝未知回退项和无效思考等级", () => {
  const ref = "ollama:local:7b";
  const config = { defaultModel: ref, models: { [ref]: {} } };
  assert.deepEqual(parseModelConfig(config).fallback, []);
  assert.throws(() => parseModelConfig({ ...config, fallback: ["openai:unknown"] }), /fallback/);
  assert.throws(() => parseModelConfig({ ...config, fallback: [ref] }), /fallback/);
  assert.throws(() => parseModelConfig({ ...config, models: { [ref]: { thinkingLevel: "ultra" } } }), /thinkingLevel/);
});

test("模型回退沿用会话，冷却期后回到首选，也可手动切换模型与思考等级", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "veloce-model-routing-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const primary = "custom-openai:primary";
  const backup = "deepseek:deepseek-flash";
  const local = "custom-openai:manual:7b";
  const file = path.join(directory, "models.json");
  writeFileSync(file, JSON.stringify({
    defaultModel: primary,
    models: { [primary]: {}, [backup]: { thinkingLevel: "medium" }, [local]: {} },
    fallback: [backup],
  }));
  const calls: {
    model: string;
    messages: { role: string; content: unknown }[];
    tools?: { function: { name: string } }[];
    reasoning_effort?: string;
    thinking?: { type: string };
  }[] = [];
  let rejectPrimary = true;
  let rejectCatalog = false;
  let catalogRequests = 0;
  let steer: Steer | undefined;
  let delivered = 0;
  const mock = createServer(async (req, res) => {
    if (req.url === "/custom/v1/models") return res.writeHead(404).end();
    if (req.url === "/v1/models") {
      catalogRequests++;
      assert.equal(req.headers.authorization, "Bearer test-key");
      res.writeHead(rejectCatalog ? 503 : 200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [
        { id: "deepseek-flash", name: "Discovered Flash", effort: { supported_levels: ["low", "high", "max"] } },
        { id: "deepseek-test-new", name: "Discovered Model", input_modalities: ["text", "image"],
          output_modalities: ["text"], context_window: 128_000, max_output_tokens: 8192,
          effort: { supported_levels: ["low", "max"] } },
        { id: "deepseek-test-image", input_modalities: ["text"], output_modalities: ["image"] },
      ] }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as typeof calls[number];
    calls.push(body);
    const userMessage = JSON.stringify(body.messages.filter((msg) => msg.role === "user").at(-1));
    if (userMessage.includes("Original steering request")) {
      assert.ok(steer);
      steer("Adjust the active task", () => { delivered += 1; });
      steer("Adjust the active task", () => { delivered += 1; });
    }
    const runTool = body.model === "primary" && userMessage.includes("Run the test tool");
    const runCode = userMessage.includes("Run the Code Mode test") && body.messages.at(-1)?.role === "user";
    if (body.model === "primary" && (rejectPrimary || (runTool && body.messages.at(-1)?.role === "tool"))) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Invalid test key", type: "authentication_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: " + JSON.stringify({
      id: "chat-test", object: "chat.completion.chunk", created: 0, model: body.model,
      choices: [{
        index: 0,
        delta: runCode
          ? { role: "assistant", tool_calls: [{ index: 0, id: "test-code", type: "function",
              function: { name: "codemode", arguments: JSON.stringify({
                code: 'return (await tools.bash({ command: "printf codemode-test" })).output;'
              }) } }] }
          : runTool
          ? { role: "assistant", tool_calls: [{ index: 0, id: "test-tool", type: "function",
              function: { name: "bash", arguments: JSON.stringify({ command: "printf routing-tool-test" }) } }] }
          : { role: "assistant", content: "reply from " + body.model },
        finish_reason: runTool || runCode ? "tool_calls" : "stop"
      }]
    }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => mock.listen(0, "127.0.0.1", resolve));
  t.after(() => { mock.closeAllConnections(); mock.close(); });
  const endpoint = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`;
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.host !== new URL(endpoint).host) return Promise.reject(new Error("No test fixture"));
    return fetchLocal(input, options);
  });
  for (const [name, value] of Object.entries({
    STUPID_MODELS_FILE: file, STUPID_DATA_DIR: directory, CUSTOM_OPENAI_BASE_URL: endpoint.replace("/v1", "/custom/v1"),
    CUSTOM_OPENAI_API_KEY: "test-key", DEEPSEEK_BASE_URL: endpoint, DEEPSEEK_API_KEY: "test-key",
    STUPID_CODE_MODE: "1",
  })) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }

  const [catalog] = await Promise.all([getModelCatalog(), getModelCatalog()]);
  assert.deepEqual(catalog.models.map((item) => item.ref), [primary, backup, local]);
  assert.deepEqual(catalog.models[1], {
    ref: backup, name: "Discovered Flash", levels: ["off", "low", "high", "max"], thinkingLevel: "high"
  });
  assert.deepEqual(catalog.models[2].levels, ["off"]);
  await getModelCatalog();
  assert.equal(catalogRequests, 1);
  const progress: ChatProgress[] = [];
  const turn = { chatId: "routing-test", contextKey: "routing-test", strict: true,
    onProgress: (event: ChatProgress) => progress.push(event) };
  const first = await chat({ ...turn, text: "Remember the word violet." });
  assert.equal(first.replyText, "reply from deepseek-flash");
  assert.deepEqual(progress.filter((event) => event.type === "model_fallback"), [
    { type: "model_fallback", from: primary, to: backup }
  ]);
  assert.equal(calls[1].messages.filter((msg) => msg.role === "user").length, 1);
  assert.equal(calls[1].reasoning_effort, "high");

  // 回退之后同一会话沿用备用模型：不再请求已知失效的首选模型
  const stickyStart = calls.length;
  assert.equal((await chat({ ...turn, text: "Continue." })).replyText, "reply from deepseek-flash");
  assert.deepEqual(calls.slice(stickyStart).map((call) => call.model), ["deepseek-flash"]);
  assert.equal(progress.filter((event) => event.type === "model_fallback").length, 1);
  assert.equal(calls.at(-1)?.messages.filter((msg) => msg.role === "user").length, 2);

  // 冷却期结束后重新从首选模型开始，成功即恢复首选
  rejectPrimary = false;
  const expired = Date.now() + 11 * 60 * 1000;
  const clock = t.mock.method(Date, "now", () => expired);
  try {
    assert.equal((await chat({ ...turn, text: "Continue later." })).replyText, "reply from primary");
  } finally {
    clock.mock.restore();
  }
  assert.equal((await chat({ ...turn, text: "Switch.", modelSelection: { model: local } })).replyText, "reply from manual:7b");
  await chat({ ...turn, text: "Think.", modelSelection: { model: backup, thinkingLevel: "max" } });
  assert.equal(calls.at(-1)?.reasoning_effort, "max");

  const beforeTool = calls.length;
  await assert.rejects(chat({ ...turn, text: "Run the test tool." }), /401|Invalid test key/);
  assert.deepEqual(calls.slice(beforeTool).map((call) => call.model), ["primary", "primary"]);
  assert.equal(progress.filter((event) => event.type === "tool_started").length, 1);

  const beforeCode = calls.length;
  await chat({ ...turn, text: "Run the Code Mode test.", ephemeral: true });
  assert.deepEqual(
    calls[beforeCode].tools?.map((tool) => tool.function.name).filter((name) => name === "bash" || name === "codemode").sort(),
    ["bash", "codemode"]
  );
  assert.match(JSON.stringify(calls.at(-1)?.messages.at(-1)), /Script completed[\s\S]*codemode-test/);

  const beforeSteering = calls.length;
  await chat({ ...turn, text: "Original steering request", onSteerControl: (control) => { steer = control; } });
  assert.equal(steer, undefined);
  assert.equal(delivered, 2);
  assert.match(JSON.stringify(calls[beforeSteering + 1].messages.at(-1)), /Adjust the active task/);
  assert.equal(JSON.stringify(calls.at(-1)?.messages).match(/Adjust the active task/g)?.length, 2);

  delete process.env.STUPID_MODELS_FILE;
  const previousDefault = process.env.STUPID_MODEL;
  process.env.STUPID_MODEL = backup;
  t.after(() => {
    if (previousDefault === undefined) delete process.env.STUPID_MODEL;
    else process.env.STUPID_MODEL = previousDefault;
  });
  const discovered = "deepseek:deepseek-test-new";
  const automatic = await getModelCatalog();
  const deepseekModels = automatic.models.filter(({ ref }) => ref.startsWith("deepseek:"));
  assert.deepEqual(deepseekModels.map((model) => model.ref), [backup, discovered]);
  assert.deepEqual(deepseekModels[1].levels, ["off", "low", "max"]);
  const discoveryTime = Date.now();
  rejectCatalog = true;
  let now = discoveryTime + 23 * 60 * 60 * 1000;
  const date = t.mock.method(Date, "now", () => now);
  try {
    assert.deepEqual((await getModelCatalog()).models, automatic.models);
    assert.equal(catalogRequests, 1);
    now = discoveryTime + 24 * 60 * 60 * 1000 + 1000;
    assert.deepEqual((await getModelCatalog()).models, automatic.models);
    assert.equal(catalogRequests, 2);
  } finally {
    date.mock.restore();
  }
  const afterRefresh = await chat({ ...turn, text: "Use discovered model.",
    modelSelection: { model: discovered, thinkingLevel: "low" } });
  assert.equal(afterRefresh.replyText, "reply from deepseek-test-new");
  assert.equal(calls.at(-1)?.reasoning_effort, "low");
  await chat({ ...turn, text: "Disable thinking.", modelSelection: { model: discovered, thinkingLevel: "off" } });
  assert.deepEqual(calls.at(-1)?.thinking, { type: "disabled" });
  assert.equal(calls.at(-1)?.reasoning_effort, undefined);

  const abort = new AbortController();
  abort.abort();
  const count = calls.length;
  await assert.rejects(chat({ ...turn, text: "Cancelled", signal: abort.signal }), { name: "AbortError" });
  assert.equal(calls.length, count);
});
