import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket } from "ws";
import { RTCPeerConnection } from "werift";
import { startRemoteRelay } from "./remote-relay.js";
import { startRemoteHost } from "./remote-host.js";
import { celestoDesktopConfig, createCelestoBashTool } from "../celesto.js";
import { startTaskServer } from "./server.js";
import { TaskBoard } from "./task-board.js";

const token = "remote-test-secret-123456";
test("公网信令鉴权、页面与真实 DataChannel 任务闭环", { timeout: 60000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "stupid-remote-"));
  const workspace = path.join(directory, "workspace");
  await fs.mkdir(workspace);
  const attachmentPrompts: string[] = [];
  const board = new TaskBoard(path.join(directory, "tasks"), workspace, async ({ text, signal, onSteerControl }) => {
    if (text === "等待取消") {
      onSteerControl?.((_text, delivered) => delivered());
      await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
    }
    if (text.startsWith("请查看附件。")) {
      attachmentPrompts.push(text);
      if (attachmentPrompts.length === 1) throw new Error("模拟首次模型调用失败");
    }
    signal?.throwIfAborted();
    return { replyText: "远程完成" };
  });
  const modelsFile = path.join(directory, "models.json");
  await fs.writeFile(modelsFile, JSON.stringify({
    defaultModel: "ollama:rpc-test", models: { "ollama:rpc-test": {} }
  }));
  const previousModelsFile = process.env.STUPID_MODELS_FILE;
  process.env.STUPID_MODELS_FILE = modelsFile;
  t.after(() => {
    if (previousModelsFile === undefined) delete process.env.STUPID_MODELS_FILE;
    else process.env.STUPID_MODELS_FILE = previousModelsFile;
  });
  const desktopImage = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const desktopCli = path.join(directory, "celesto");
  await fs.writeFile(desktopCli, `#!/bin/sh\nprintf '%s' '{"data":{"vm":{"status":"running","ssh_port":2200}}}'\n`, { mode: 0o700 });
  await fs.writeFile(path.join(directory, "ssh"), "#!/bin/sh\nprintf '\\377\\330\\001\\002\\003\\377\\331'\n", { mode: 0o700 });
  const restoreDesktopEnv = Object.entries({
    STUPID_CELESTO_DESKTOP: "test-desktop",
    STUPID_CELESTO_CLI: desktopCli,
    PATH: directory + path.delimiter + process.env.PATH
  }).map(([key, value]) => {
    const previous = process.env[key];
    process.env[key] = value;
    return () => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    };
  });
  t.after(() => restoreDesktopEnv.forEach((restore) => restore()));
  const local = await startTaskServer(board, { host: "127.0.0.1", port: 0, token });
  const relay = await startRemoteRelay({ port: 0, token, username: "owner", password: "relay-password-for-tests" });
  const port = (relay.address() as any).port;
  const signalUrl = `ws://127.0.0.1:${port}/signal`;
  const pc = new RTCPeerConnection({ iceServers: [] });
  let stop = () => {};
  const sockets: WebSocket[] = [];
  t.after(async () => {
    stop(); for (const ws of sockets) ws.terminate(); await pc.close();
    local.closeAllConnections(); relay.closeAllConnections();
    await Promise.all([new Promise<void>((r) => local.close(() => r())), new Promise<void>((r) => relay.close(() => r()))]);
    await fs.rm(directory, { recursive: true, force: true });
  });
  const login = await fetch(`http://127.0.0.1:${port}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "owner", password: "relay-password-for-tests" }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const page = await fetch(`http://127.0.0.1:${port}/tasks`, { headers: { Cookie: cookie } }).then((r) => r.text());
  const highlight = await fetch(`http://127.0.0.1:${port}/vendor/highlight.js`, { headers: { Cookie: cookie } });
  assert.equal(highlight.status, 200);
  await highlight.arrayBuffer();
  assert.ok(page.includes('<script src="/remote.js"></script>'));
  const unauthorized = new WebSocket(signalUrl); sockets.push(unauthorized);
  await once(unauthorized, "open");
  const denied = once(unauthorized, "close");
  unauthorized.send(JSON.stringify({ role: "host", token: "wrong" }));
  assert.equal((await denied)[0], 4001);
  stop = startRemoteHost({ url: signalUrl, token, localUrl: `http://127.0.0.1:${(local.address() as any).port}`, board });
  // Wait until the host registration is acknowledged, without relying on a fixed delay.
  let ws: WebSocket | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const candidate = new WebSocket(signalUrl, { headers: { Cookie: cookie } }); sockets.push(candidate);
    await once(candidate, "open");
    const reply = Promise.race([once(candidate, "message").then(([raw]) => JSON.parse(raw.toString())), once(candidate, "close").then(() => null)]);
    candidate.send(JSON.stringify({ role: "client", token }));
    if (await reply) { ws = candidate; break; }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(ws);
  const channel = pc.createDataChannel("tasks");
  const opened = channel.stateChange.watch((s) => s === "open", 30000);
  ws.on("message", (raw) => { const msg = JSON.parse(raw.toString()); if (msg.type === "answer") void pc.setRemoteDescription({ type: "answer", sdp: msg.sdp }); });
  await pc.setLocalDescription(await pc.createOffer());
  ws.send(JSON.stringify({ type: "offer", sdp: pc.localDescription!.sdp }));
  await opened;
  const events: any[] = [];
  channel.onMessage.subscribe((raw) => events.push(JSON.parse(raw.toString())));
  async function request(url: string, method = "GET", body?: string, authorization = `Bearer ${token}`, chunked = false) {
    const id = String(Math.random());
    const send = (message: object) => channel.send(JSON.stringify({ id, ...message }));
    if (chunked && body) {
      send({ type: "request_start", authorization });
      for (let offset = 0; offset < body.length; offset += 12_000) {
        send({ type: "request_chunk", data: body.slice(offset, offset + 12_000) });
      }
      send({ type: "request_end" });
    } else send({ url, method, body, authorization });
    for (let i = 0; i < 1000; i++) {
      const error = events.find((e) => e.id === id && e.type === "error");
      if (error) throw new Error(error.error);
      if (events.some((e) => e.id === id && e.type === "end")) {
        const response = events.find((e) => e.id === id && e.type === "response");
        const bytes = Buffer.from(events.filter((e) => e.id === id && e.type === "chunk").map((e) => e.data).join(""), "base64");
        return { status: response.status, headers: response.headers, body: bytes.toString(), bytes };
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("RPC timeout");
  }
  assert.equal((await request("/api/tasks", "GET", undefined, "Bearer wrong")).status, 401);
  assert.equal((await request("/api/tasks/models", "GET", undefined, "Bearer wrong")).status, 401);
  assert.equal((await request("/api/desktop/frame", "GET", undefined, "Bearer wrong")).status, 401);
  assert.deepEqual(JSON.parse((await request("/api/desktop")).body), { enabled: true });
  assert.deepEqual(JSON.parse((await request("/api/system?desktop=1")).body), { enabled: true, control: true });
  const control = (body: object, key = `Bearer ${token}`) => request("/api/desktop/control", "POST", JSON.stringify(body), key);
  assert.equal((await control({ action: "acquire" }, "Bearer wrong")).status, 401);
  const acquired = await control({ action: "acquire" });
  assert.equal(acquired.status, 200);
  const { lease } = JSON.parse(acquired.body);
  const desktopBash = createCelestoBashTool(workspace, celestoDesktopConfig()!);
  await assert.rejects(desktopBash.execute("test", { command: "true" }, undefined, undefined, {} as never), /正在接管/);
  assert.equal((await control({ action: "acquire" })).status, 409);
  assert.equal((await control({ action: "input", lease: "wrong", events: [{ type: "key", key: "Return" }] })).status, 409);
  assert.equal((await control({ action: "input", lease, events: [{ type: "key", key: "a;whoami" }] })).status, 400);
  assert.equal((await control({ action: "input", lease, events: [{ type: "click", x: 5000, y: 5000, button: 1 }] })).status, 200);
  assert.equal((await control({ action: "release", lease })).status, 200);
  assert.equal((await control({ action: "renew", lease })).status, 409);
  const frame = await request("/api/desktop/frame");
  assert.equal(frame.status, 200);
  assert.equal(frame.headers["content-type"], "image/jpeg");
  assert.equal(frame.headers["cache-control"], "no-store");
  assert.deepEqual(frame.bytes, desktopImage);
  const models = await request("/api/tasks/models");
  assert.equal(models.status, 200);
  assert.equal(JSON.parse(models.body).defaultModel, "ollama:rpc-test");
  assert.equal((await request("/api/tasks", "POST", JSON.stringify({
    text: "远程指令", model: "ollama:rpc-test", thinkingLevel: "high"
  }))).status, 400);
  const submitted = await request("/api/tasks", "POST", JSON.stringify({
    text: "远程指令", model: "ollama:rpc-test", thinkingLevel: "off"
  }));
  assert.equal(submitted.status, 201);
  const id = JSON.parse(submitted.body).id;
  const result = await request(`/api/tasks/${id}`);
  assert.equal(JSON.parse(result.body).result, "远程完成");
  assert.deepEqual(JSON.parse(result.body).modelSelection, { model: "ollama:rpc-test", thinkingLevel: "off" });
  assert.ok(events.some((e) => e.type === "changed"));
  const markdown = "# 转换结果\n\n| 名称 | 数值 |";
  const original = Buffer.alloc(96 * 1024, 0x52);
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKzUAAAAASUVORK5CYII=", "base64");
  // ZIP fixtures contain one deflated file each, with a normal or traversing path.
  const zip = "UEsDBBQAAAAIAFeaal1b+W1rEAAAAA4AAAAOAAAAZG9jcy9yZWFkbWUubWRTVojyDFBIzs8rSc0r4QIAUEsBAhQDFAAAAAgAV5pqXVv5bWsQAAAADgAAAA4AAAAAAAAAAAAAAIABAAAAAGRvY3MvcmVhZG1lLm1kUEsFBgAAAAABAAEAPAAAADwAAAAAAA==";
  const unsafeZip = "UEsDBBQAAAAIAFeaal1b+W1rEAAAAA4AAAAMAAAALi4vZXNjYXBlLm1kU1aI8gxQSM7PK0nNK+ECAFBLAQIUAxQAAAAIAFeaal1b+W1rEAAAAA4AAAAMAAAAAAAAAAAAAACAAQAAAAAuLi9lc2NhcGUubWRQSwUGAAAAAAEAAQA6AAAAOgAAAAAA";
  const payload = JSON.stringify({ text: "", attachments: [
    { name: "原件.xls", data: original.toString("base64"), markdown },
    { name: "图.png", data: image.toString("base64") },
    { name: "archive.ZIP", data: zip },
    { name: "notes.txt", data: Buffer.from("plain text").toString("base64") }
  ] });
  assert.equal((await request("/api/tasks", "POST", JSON.stringify({ text: "上传", attachments: [
    { name: "../escape.png", data: image.toString("base64") }
  ] }))).status, 400);
  assert.equal((await request("/api/tasks", "POST", JSON.stringify({ text: "上传", attachments: [
    { name: "missing.pdf", data: original.subarray(0, 100).toString("base64") }
  ] }))).status, 400);
  await assert.rejects(request("/api/tasks", "POST", payload, "Bearer wrong", true), /访问密钥无效/);
  await assert.rejects(fs.readdir(path.join(workspace, "tmp-uploads")), { code: "ENOENT" });
  const invalidUpload = await request("/api/tasks", "POST", JSON.stringify({ text: "", attachments: [
    { name: "unsafe.zip", data: unsafeZip }
  ] }));
  assert.equal(invalidUpload.status, 400);
  assert.deepEqual(await fs.readdir(path.join(workspace, "tmp-uploads")), []);
  const uploaded = await request("/api/tasks", "POST", payload, `Bearer ${token}`, true);
  assert.equal(uploaded.status, 201);
  const uploadedId = JSON.parse(uploaded.body).id;
  const task = JSON.parse((await request(`/api/tasks/${uploadedId}`)).body);
  assert.equal(task.status, "failed");
  assert.equal(task.text, "请查看附件。");
  const [document, picture, archive, notes] = task.attachments;
  assert.deepEqual(await fs.readFile(path.join(workspace, document.path)), original);
  assert.equal(await fs.readFile(path.join(workspace, document.markdownPath), "utf8"), markdown);
  assert.deepEqual(await fs.readFile(path.join(workspace, picture.path)), image);
  assert.ok(attachmentPrompts[0].includes(document.markdownPath) && attachmentPrompts[0].includes(picture.path));
  assert.equal(await fs.readFile(path.join(workspace, archive.path), "base64"), zip);
  assert.equal(await fs.readFile(path.join(workspace, archive.extractedPath, "docs/readme.md"), "utf8"), "# ZIP content\n");
  assert.equal(await fs.readFile(path.join(workspace, notes.path), "utf8"), "plain text");
  assert.ok(attachmentPrompts[0].includes(archive.extractedPath) && attachmentPrompts[0].includes(notes.path));
  const retryUpload = await request(`/api/tasks/${uploadedId}/retry`, "POST");
  assert.equal(retryUpload.status, 201);
  const retriedTask = JSON.parse((await request(`/api/tasks/${JSON.parse(retryUpload.body).id}`)).body);
  assert.equal(retriedTask.status, "completed");
  assert.deepEqual(retriedTask.attachments, task.attachments);
  assert.deepEqual(attachmentPrompts, [attachmentPrompts[0], attachmentPrompts[0]]);
  const blocked = JSON.parse((await request("/api/tasks", "POST", JSON.stringify({ text: "等待取消" }))).body).id;
  const steering = JSON.stringify({ text: "调整远程任务" });
  assert.equal((await request(`/api/tasks/${id}/steer`, "POST", steering)).status, 409);
  assert.equal((await request(`/api/tasks/${blocked}/steer`, "POST", steering, "Bearer wrong")).status, 401);
  assert.equal((await request(`/api/tasks/${blocked}/steer`, "POST", steering)).status, 202);
  assert.deepEqual(JSON.parse((await request(`/api/tasks/${blocked}`)).body).steering,
    [{ text: "调整远程任务", delivered: true }]);
  assert.equal((await request(`/api/tasks/${blocked}/cancel?queued=1`, "POST")).status, 409);
  assert.equal((await request(`/api/tasks/${blocked}/cancel`, "POST")).status, 200);
  const retried = await request(`/api/tasks/${blocked}/retry`, "POST");
  assert.equal(retried.status, 201);
  await request(`/api/tasks/${JSON.parse(retried.body).id}/cancel`, "POST");
  const taskDir = path.join(workspace, "artifacts", id);
  await fs.mkdir(taskDir, { recursive: true });
  const file = "中文结果".repeat(20000);
  await fs.writeFile(path.join(taskDir, "result.txt"), file);
  const download = await request(`/api/tasks/${id}/file?path=result.txt`);
  assert.equal(download.body, file);
  for (const [filename, type] of [["tone.mp3", "audio/mpeg"], ["tone.m4a", "audio/mp4"]]) {
    await fs.writeFile(path.join(taskDir, filename), "audio fixture bytes");
    const audio = await request(`/api/tasks/${id}/file?path=${filename}`);
    assert.equal(audio.headers["content-type"], type);
    assert.equal(audio.body, "audio fixture bytes");
  }
  assert.equal((await request(`/api/tasks/${id}/file?path=..%2Fsecret`)).status, 404);
  assert.equal((await request("/api/artifacts", "GET", undefined, "Bearer wrong")).status, 401);
  const library = await request("/api/artifacts");
  assert.equal(library.status, 200);
  assert.ok(JSON.parse(library.body).some((item: any) => item.taskId === id && item.path === "result.txt"));
  // Exercise chunking through a response larger than a single SCTP message.
  const sessions = await request("/api/sessions");
  assert.equal(sessions.status, 200);
  assert.ok(JSON.parse(sessions.body).length > 0);
});
