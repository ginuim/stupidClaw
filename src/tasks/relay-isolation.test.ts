import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { WebSocket } from "ws";
import { startRemoteRelay } from "./remote-relay.js";

const a = "instance-a-secret-123456";
const b = "instance-b-secret-123456";
const password = "relay-login-password-123";
test("relay 登录门禁、双实例路由、越房间答案与断线隔离", { timeout: 10000 }, async (t) => {
  const server = await startRemoteRelay({ port: 0, instances: { work: a, personal: b }, username: "owner", password });
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  for (const asset of ["/", "/tasks", "/tasks.js", "/remote.js"]) {
    const response = await fetch(url + asset, { redirect: "manual" });
    assert.equal(response.status, 302); assert.equal(response.headers.get("location"), "/login");
  }
  assert.ok((await fetch(url + "/login").then((r) => r.text())).includes('id="accountForm"'));
  async function login(pass: string, extra = {}) {
    return fetch(url + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json", ...extra }, body: JSON.stringify({ username: "owner", password: pass }) });
  }
  assert.equal((await login("wrong")).status, 401);
  assert.equal((await login(password, { Origin: "https://evil.example" })).status, 403);
  const response = await login(password, { "X-Forwarded-Proto": "https" });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict;.*Secure/);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  const headers = { Cookie: cookie };
  assert.equal((await fetch(url + "/tasks", { headers })).status, 200);
  async function connect(role: string, token: string, authenticated = false) {
    const ws = new WebSocket(url.replace("http", "ws") + "/signal", { headers: authenticated ? headers : {} }); sockets.push(ws);
    await once(ws, "open");
    return { ws, register() { ws.send(JSON.stringify({ role, token })); } };
  }
  async function ready(role: string, token: string) {
    const item = await connect(role, token, role === "client");
    const ack = once(item.ws, "message"); item.register();
    return { ws: item.ws, ack: JSON.parse(String((await ack)[0])) };
  }
  const ha = await ready("host", a), hb = await ready("host", b);
  const duplicate = await connect("host", a); const denied = once(duplicate.ws, "close"); duplicate.register();
  assert.equal((await denied)[0], 4009);
  const anonymous = await connect("client", a); const blocked = once(anonymous.ws, "close"); anonymous.register();
  assert.equal((await blocked)[0], 4003);
  const ca = await ready("client", a), cb = await ready("client", b);
  assert.equal(ca.ack.instance, "work"); assert.equal(cb.ack.instance, "personal");
  const receivedA: any[] = [], receivedB: any[] = [];
  ca.ws.on("message", (raw) => receivedA.push(JSON.parse(String(raw))));
  cb.ws.on("message", (raw) => receivedB.push(JSON.parse(String(raw))));
  // An answer addressed to another room's real client ID must never escape.
  hb.ws.send(JSON.stringify({ type: "answer", id: ca.ack.id, sdp: "cross-room" }));
  for (const [host, client, sdp] of [[ha, ca, "offer-a"], [hb, cb, "offer-b"]] as const) {
    const offer = once(host.ws, "message"); client.ws.send(JSON.stringify({ type: "offer", sdp }));
    assert.deepEqual(JSON.parse(String((await offer)[0])), { type: "offer", id: client.ack.id, sdp });
    const answer = once(client.ws, "message"); host.ws.send(JSON.stringify({ type: "answer", id: client.ack.id, sdp: "answer-" + sdp }));
    assert.equal(JSON.parse(String((await answer)[0])).sdp, "answer-" + sdp);
  }
  assert.equal(receivedA.length, 1); assert.equal(receivedB.length, 1);
  const closedA = once(ca.ws, "close"); ha.ws.close(); assert.equal((await closedA)[0], 4004);
  const stillLive = once(hb.ws, "message"); cb.ws.send(JSON.stringify({ type: "offer", sdp: "still-live" }));
  assert.equal(JSON.parse(String((await stillLive)[0])).sdp, "still-live");
  const closedB = once(cb.ws, "close");
  assert.equal((await fetch(url + "/auth/logout", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" })).status, 204);
  assert.equal((await closedB)[0], 4003);
  assert.equal((await fetch(url + "/tasks", { headers, redirect: "manual" })).status, 302);
  const oldSession = await connect("client", b, true); const expired = once(oldSession.ws, "close"); oldSession.register();
  assert.equal((await expired)[0], 4003);
  assert.equal(hb.ws.readyState, WebSocket.OPEN);
});

test("relay refuses duplicate instance keys and missing login credentials", async () => {
  await assert.rejects(startRemoteRelay({ port: 0, instances: { a, b: a }, username: "owner", password }), /实例密钥/);
  await assert.rejects(startRemoteRelay({ port: 0, token: a, username: "", password: "" }), /STUPID_RELAY_USERNAME/);
});
