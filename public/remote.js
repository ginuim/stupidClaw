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
