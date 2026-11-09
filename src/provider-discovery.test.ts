import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chat, getModelCatalog } from "./engine.js";
import { discoverModelsForInit } from "./provider-discovery.js";

test("目录发现支持各家鉴权、本地能力和自定义配置", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stupid-provider-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const key = "discovery-test-key";
  const environment = {
    OPENAI_API_KEY: key, ANTHROPIC_API_KEY: key, GEMINI_API_KEY: key, OPENROUTER_API_KEY: key,
    GROQ_API_KEY: key, XAI_API_KEY: key, MISTRAL_API_KEY: key, MOONSHOT_API_KEY: key,
    DASHSCOPE_API_KEY: key, ZHIPU_API_KEY: key, MINIMAX_API_KEY: key, MINIMAX_CN_API_KEY: key,
    DEEPSEEK_API_KEY: key, OLLAMA_API_KEY: key, LMSTUDIO_API_KEY: key,
    CUSTOM_OPENAI_API_KEY: key, CUSTOM_ANTHROPIC_API_KEY: key,
    OLLAMA_BASE_URL: "http://127.0.0.1:11434", LMSTUDIO_BASE_URL: "http://127.0.0.1:1234/v1",
    CUSTOM_OPENAI_BASE_URL: "https://custom-openai.test/v1", CUSTOM_ANTHROPIC_BASE_URL: "https://custom-anthropic.test/v1",
    STUPID_DATA_DIR: root, STUPID_MODELS_FILE: undefined, STUPID_MODEL: "deepseek:deepseek-flash", STUPID_THINKING_LEVEL: "xhigh",
  };
  for (const [name, value] of Object.entries(environment)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const lists: Record<string, string> = {
    "api.openai.com": "gpt-5-discovery-fixture", "api.groq.com": "llama-discovery-fixture",
    "api.x.ai": "grok-discovery-fixture", "api.mistral.ai": "mistral-discovery-fixture",
    "api.moonshot.cn": "kimi-k3", "dashscope.aliyuncs.com": "qwen-discovery-fixture",
    "open.bigmodel.cn": "glm-discovery-fixture", "api.minimax.io": "MiniMax-M-fixture",
    "api.minimaxi.com": "MiniMax-M-fixture", "custom-openai.test": "custom-fixture:7b",
    "api.deepseek.com": "deepseek-flash",
  };
  const calls: string[] = [];
  let ollamaRequest: { model: string; reasoning_effort: string } | undefined;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url.host + url.pathname);
    const headers = new Headers(init?.headers);
    if (url.hostname === "generativelanguage.googleapis.com") {
      assert.equal(headers.get("x-goog-api-key"), key);
      return Response.json({ models: [
        { name: "models/gemini-discovery-fixture", supportedGenerationMethods: ["generateContent"] },
        { name: "models/embed-fixture", supportedGenerationMethods: ["embedContent"] },
      ] });
    }
    if (["api.anthropic.com", "custom-anthropic.test"].includes(url.hostname)) {
      assert.equal(headers.get("x-api-key"), key);
      assert.equal(headers.get("anthropic-version"), "2023-06-01");
      return Response.json({ data: [{ id: url.hostname === "api.anthropic.com" ? "claude-fixture" : "custom-claude" }] });
    }
    assert.equal(headers.get("authorization"), `Bearer ${key}`);
    if (url.host === "127.0.0.1:11434") {
      if (url.pathname === "/v1/chat/completions") {
        ollamaRequest = JSON.parse(String(init?.body));
        const chunk = { id: "ollama-fixture", object: "chat.completion.chunk", model: "gpt-oss:20b",
          choices: [{ index: 0, delta: { role: "assistant", content: "Ollama reply" }, finish_reason: "stop" }] };
        return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (url.pathname === "/api/tags") return Response.json({ models: [{ name: "gpt-oss:20b" }, { name: "hidden:7b" }] });
      assert.equal(url.pathname, "/api/show");
      const { model } = JSON.parse(String(init?.body));
      return Response.json(model === "gpt-oss:20b"
        ? { capabilities: ["completion", "tools"], thinking: { values: ["low", "medium", "high"] } }
        : { capabilities: ["embedding"] });
    }
    if (url.host === "127.0.0.1:1234") {
      assert.equal(url.pathname, "/api/v1/models");
      return Response.json({ models: [
        { key: "local-llm", type: "llm", display_name: "Local LLM", capabilities: { vision: true } },
        { key: "local-encoder", type: "embedding" },
      ] });
    }
    if (url.hostname === "openrouter.ai") {
      assert.equal(url.pathname, "/api/v1/models/user");
      return Response.json({ data: [{ id: "vendor/model-fixture", architecture: { output_modalities: ["text"] } }] });
    }
    const id = lists[url.hostname];
    assert.ok(id, "Unexpected model endpoint: " + url.hostname);
    return Response.json({ data: [{ id }, { id: "text-embedding-fixture" }] });
  });

  const { models } = await getModelCatalog();
  const catalog = new Map(models.map((model) => [model.ref, model]));
  for (const ref of [
    "deepseek:deepseek-flash", "openai:gpt-5-discovery-fixture", "anthropic:claude-fixture",
    "google:gemini-discovery-fixture", "openrouter:vendor/model-fixture", "groq:llama-discovery-fixture",
    "xai:grok-discovery-fixture", "mistral:mistral-discovery-fixture", "kimi:kimi-k3", "dashscope:qwen-discovery-fixture",
    "bigmodel:glm-discovery-fixture", "minimax:MiniMax-M-fixture", "minimax-cn:MiniMax-M-fixture",
    "ollama:gpt-oss:20b", "lmstudio:local-llm", "custom-openai:custom-fixture:7b", "custom-anthropic:custom-claude",
  ]) assert.ok(catalog.has(ref), "Missing " + ref);
  assert.deepEqual(catalog.get("deepseek:deepseek-flash")?.levels, ["off", "low", "high", "max"]);
  assert.equal(catalog.get("deepseek:deepseek-flash")?.thinkingLevel, "high");
  assert.deepEqual(catalog.get("ollama:gpt-oss:20b")?.levels, ["low", "medium", "high"]);
  assert.ok(!models.some(({ ref }) => /embedding|local-encoder|ollama:hidden/.test(ref)));
  const requests = calls.length;
  await getModelCatalog();
  assert.equal(calls.length, requests);

  const reply = await chat({ chatId: "ollama-discovery", text: "Ping", strict: true, ephemeral: true,
    modelSelection: { model: "ollama:gpt-oss:20b", thinkingLevel: "high" } });
  assert.equal(reply.replyText, "Ollama reply");
  assert.equal(ollamaRequest?.model, "gpt-oss:20b");
  assert.equal(ollamaRequest?.reasoning_effort, "high");

  const config = path.join(root, "models.json");
  const manual = "custom-openai:offline-manual";
  fs.writeFileSync(config, JSON.stringify({ defaultModel: manual, models: {
    [manual]: { name: "Offline manual", input: ["text", "image"], contextWindow: 32000,
      maxTokens: 4000, thinkingLevels: ["off", "high"], thinkingLevel: "high" },
  } }));
  process.env.STUPID_MODELS_FILE = config;
  assert.deepEqual((await getModelCatalog()).models, [{
    ref: manual, name: "Offline manual", levels: ["off", "high"], thinkingLevel: "high",
  }]);
  assert.deepEqual(await discoverModelsForInit("lmstudio", key, environment.LMSTUDIO_BASE_URL).then((entries) =>
    entries.map(({ id }) => id)), ["local-llm"]);
});
