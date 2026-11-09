/* Only loaded by the public signaling server. No media tracks are requested. */
(() => {
  let active, opening, currentToken, generation = 0;
  const pending = new Map();
  let changed = () => {};
  let route = "正在识别线路";
  async function detectRoute(pc) {
    try {
      const stats = await pc.getStats();
      let pair;
      stats.forEach((entry) => {
        if (entry.type === "transport" && entry.selectedCandidatePairId) pair = stats.get(entry.selectedCandidatePairId);
      });
      if (!pair) stats.forEach((entry) => {
        if (entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated) pair = entry;
      });
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      route = !local || !remote ? "线路未知" :
        local.candidateType === "relay" || remote.candidateType === "relay" ? "服务器转发（TURN）" : "直连（P2P）";
    } catch { route = "线路未知"; }
  }
  function close() {
    generation++;
    opening = null;
    if (active) { active.pc.close(); active.ws.close(); active = null; }
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("远程连接已断开；操作可能已执行，请刷新确认。")); }
    pending.clear();
  }
  const progress = (stage) => window.dispatchEvent(new CustomEvent("stupid-connection-progress", { detail: stage }));
  function connect(token) {
    if (token !== currentToken) { close(); currentToken = token; }
    if (active?.channel.readyState === "open") return Promise.resolve(active.channel);
    if (opening) return opening;
    const version = generation;
    opening = new Promise((resolve, reject) => {
      const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/signal");
      let pc, channel, settled = false;
      const timer = setTimeout(() => fail(new Error("连接超时，请检查本机在线状态及 TURN 配置。")), 45000);
      function fail(error) {
        clearTimeout(timer);
        if (version === generation) close();
        pc?.close(); ws.close();
        if (!settled) { settled = true; reject(error); }
      }
      ws.onopen = () => ws.send(JSON.stringify({ role: "client", token }));
      ws.onclose = (event) => {
        if (event.code === 4003) { location.replace("/login"); }
        const error = new Error(event.code === 4001 ? "访问密钥无效" : "本机离线或信令连接中断");
        if (event.code === 4001) error.status = 401;
        fail(error);
      };
      ws.onerror = () => fail(new Error("无法连接公网信令服务"));
      ws.onmessage = async (event) => {
        try {
          if (version !== generation) return;
          const msg = JSON.parse(event.data);
          if (msg.type === "answer") { await pc.setRemoteDescription({ type: "answer", sdp: msg.sdp }); return; }
          if (msg.type !== "ready") return;
          if (!window.RTCPeerConnection) throw new Error("当前浏览器不支持 WebRTC");
          window.dispatchEvent(new CustomEvent("stupid-instance", { detail: msg.instance || "" }));
          progress("connecting");
          pc = new RTCPeerConnection({ iceServers: msg.iceServers });
          channel = pc.createDataChannel("tasks", { ordered: true });
          active = { ws, pc, channel };
          channel.onopen = async () => { await detectRoute(pc); progress("loading"); clearTimeout(timer); settled = true; opening = null; resolve(channel); };
          channel.onclose = () => fail(new Error("WebRTC 已断开"));
          channel.onerror = () => fail(new Error("WebRTC 通道错误"));
          channel.onmessage = (event) => {
            try {
              const data = JSON.parse(event.data);
              if (data.type === "changed") { changed(); return; }
              const item = pending.get(data.id);
              if (!item) return;
              if (data.type === "response") { item.status = data.status; item.headers = data.headers; }
              if (data.type === "chunk") {
                item.body += data.data;
                if (item.body.length > 24 * 1024 * 1024) throw new Error("响应过大");
              }
              if (data.type === "end" || data.type === "error") {
                clearTimeout(item.timer); pending.delete(data.id);
                if (data.type === "error") item.reject(new Error(data.error));
                else {
                  const bytes = Uint8Array.from(atob(item.body), (char) => char.charCodeAt(0));
                  item.resolve(new Response(bytes, { status: item.status, headers: item.headers }));
                }
              }
            } catch { fail(new Error("远程响应无效")); }
          };
          await pc.setLocalDescription(await pc.createOffer());
          if (pc.iceGatheringState !== "complete") await new Promise((resolve) => {
            pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
          });
          if (version === generation && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "offer", sdp: pc.localDescription.sdp }));
        } catch (error) { fail(error); }
      };
    });
    return opening;
  }
  document.addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.className = "account-actions";
    const label = document.createElement("span"); label.className = "topbar-label"; label.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:88px";
    const logout = document.createElement("button"); logout.textContent = "退出账号";
    logout.style.cssText = "border:1px solid #8885;border-radius:8px;padding:6px 10px;background:Canvas;color:CanvasText;cursor:pointer";
    logout.onclick = async (event) => {
      const control = event.currentTarget;
      control.disabled = true;
      try {
        const response = await fetch("/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (!response.ok) throw new Error();
        close(); sessionStorage.removeItem("stupidTaskToken"); location.replace("/login");
      } catch { control.disabled = false; control.textContent = "退出失败，重试"; }
    };
    const change = logout.cloneNode(true); change.textContent = "修改密码";
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "width:min(420px,calc(100% - 32px));border:1px solid #8885;border-radius:18px;padding:28px;background:Canvas;color:CanvasText";
    dialog.innerHTML = `<form id="passwordForm"><h2 style="margin:0 0 12px">修改密码</h2><p style="font-size:13px;opacity:.7">修改后请用新密码重新登录。</p>
      <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required maxlength="1024"></label>
      <label>新密码<input name="newPassword" type="password" autocomplete="new-password" required minlength="16" maxlength="1024" placeholder="至少 16 个字符"></label>
      <label>确认新密码<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="16" maxlength="1024"></label>
      <p role="alert" style="color:#d25365;font-size:13px"></p><div style="display:flex;gap:12px;justify-content:flex-end"><button type="button" id="passwordCancel">取消</button><button type="submit">保存密码</button></div></form>`;
    dialog.setAttribute("aria-label", "修改密码");
    dialog.querySelectorAll("label").forEach((node) => { node.style.cssText = "display:block;font-size:13px;margin-top:18px"; });
    dialog.querySelectorAll("input").forEach((node) => { node.style.cssText = "display:block;box-sizing:border-box;width:100%;margin-top:8px;padding:12px;border:1px solid #8885;border-radius:8px;background:Canvas;color:CanvasText;font:inherit"; });
    dialog.querySelectorAll("button").forEach((node) => { node.style.cssText = logout.style.cssText; });
    const form = dialog.querySelector("form");
    const error = dialog.querySelector('[role="alert"]');
    change.onclick = () => { form.reset(); error.textContent = ""; dialog.showModal(); };
    dialog.querySelector("#passwordCancel").onclick = () => dialog.close();
    form.onsubmit = async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      if (submit.disabled) return;
      error.textContent = "";
      const values = Object.fromEntries(new FormData(form));
      if (values.newPassword !== values.confirmPassword) { error.textContent = "两次输入的新密码不一致。"; return; }
      submit.disabled = true; submit.textContent = "正在保存…";
      try {
        const response = await fetch("/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
        if (response.status === 401) { location.replace("/login"); return; }
        if (!response.ok) throw new Error(await response.text());
        close(); sessionStorage.removeItem("stupidTaskToken"); location.replace("/login");
      } catch (failure) { error.textContent = failure.message || "保存失败，请重试。"; }
      finally { submit.disabled = false; submit.textContent = "保存密码"; }
    };
    document.body.append(dialog);

    const icon = (node, name, title) => {
      node.className = "icon-btn plain"; node.removeAttribute("style");
      node.title = title; node.setAttribute("aria-label", title);
      node.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${name}</svg>`;
    };
    icon(change, '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>', "修改密码");
    icon(logout, '<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>', "退出账号");
    bar.append(label, change, logout);
    document.querySelector(".login-top-actions").append(bar);
    const boardBar = bar.cloneNode(true);
    document.querySelector(".topbar-actions").append(boardBar);
    boardBar.querySelectorAll("button")[0].onclick = change.onclick;
    boardBar.querySelectorAll("button")[1].onclick = logout.onclick;
    void fetch("/auth/me").then((response) => response.json()).then((user) => {
      if (!user.admin) return;
      for (const target of [bar, boardBar]) {
        const link = document.createElement("a"); link.href = "/admin"; link.title = "用户与密钥管理"; link.setAttribute("aria-label", "用户与密钥管理");
        link.className = "icon-btn plain";
        link.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M17 4a3 3 0 0 1 0 6M19 14a5 5 0 0 1 2 4v2"/></svg>';
        link.style.cssText = "font-size:12px;color:inherit;text-decoration:none;white-space:nowrap"; target.prepend(link);
      }
    }).catch(() => {});
    const labels = [label, boardBar.querySelector("span")];
    window.addEventListener("stupid-instance", (event) => labels.forEach((node) => { node.textContent = event.detail; node.title = event.detail; }));
  });
  window.stupidRemote = {
    close,
    get route() { return route; },
    async fetch(url, options) {
      const token = options.headers.Authorization.slice(7);
      const channel = await connect(token);
      if (pending.size >= 8 || channel.bufferedAmount > 256 * 1024) throw new Error("远程通道繁忙，请稍后重试");
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const chunked = url === "/api/tasks" && options.method === "POST" && options.chunked;
        const send = (message) => channel.send(JSON.stringify({ id, ...message }));
        const cancel = () => {
          if (chunked && channel.readyState === "open") {
            try { send({ type: "request_cancel" }); } catch { /* 通道可能刚断开 */ }
          }
        };
        const timer = setTimeout(() => {
          pending.delete(id);
          cancel();
          reject(new Error("远程请求超时；操作可能已执行，请刷新确认。"));
        }, chunked ? 90_000 : 35_000);
        pending.set(id, { resolve, reject, timer, body: "" });
        async function sendRequest() {
          const { method = "GET", body } = options;
          const authorization = options.headers.Authorization;
          if (!chunked) return send({ url, method, body, authorization });
          send({ type: "request_start", authorization });
          for (let offset = 0; offset < body.length; offset += 12_000) {
            while (pending.has(id) && channel.bufferedAmount > 256 * 1024) {
              await new Promise((resume) => setTimeout(resume, 15));
            }
            if (!pending.has(id)) return;
            send({ type: "request_chunk", data: body.slice(offset, offset + 12_000) });
          }
          send({ type: "request_end" });
        }
        void sendRequest().catch((error) => {
          clearTimeout(timer);
          pending.delete(id);
          cancel();
          reject(error);
        });
      });
    },
    events(token, onChanged, onState) {
      changed = onChanged;
      let stopped = false, timer;
      async function check() {
        try { await connect(token); await detectRoute(active.pc); if (!stopped) onState(true); }
        catch { if (!stopped) onState(false); }
        if (!stopped) timer = setTimeout(check, 3000);
      }
      void check();
      return { close() { stopped = true; clearTimeout(timer); changed = () => {}; close(); } };
    }
  };
})();
