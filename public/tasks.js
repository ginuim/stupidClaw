const element = (id) => document.getElementById(id);
const labels = {
  queued: "排队中", running: "运行中", cancelling: "正在取消",
  completed: "已完成", failed: "失败", cancelled: "已取消"
};
let token = "";
let selected = new URL(location.href).searchParams.get("task");
let socket;
let reconnect;
let heartbeat;
let refreshTimer;
let refreshVersion = 0;
let details;

function showError(error) {
  element("error").textContent = error?.message ?? "";
}

async function request(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options?.headers }
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error ?? `请求失败（${response.status}）`);
  }
  return response;
}

function renderList(tasks) {
  const list = element("task-list");
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
  list.replaceChildren(...tasks.map((task) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.className = "task";
    button.dataset.id = task.id;
    button.setAttribute("aria-current", String(task.id === selected));
    const title = document.createElement("div");
    title.textContent = task.title;
    const meta = document.createElement("small");
    meta.className = "muted";
    meta.textContent = `${labels[task.status]} · ${task.source === "im" ? "IM" : "网页"}`;
    button.append(title, meta);
    button.onclick = () => select(task.id);
    item.append(button);
    return item;
  }));
  if (focusedId) list.querySelector(`[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
  element("empty-list").hidden = tasks.length > 0;
}

function eventText(event) {
  const detail = event.detail;
  if (detail.type === "status") return labels[detail.status];
  if (detail.type === "plan") return `计划 · ${detail.text}`;
  if (detail.type === "tool_started") return `开始运行 ${detail.tool}`;
  return `${detail.tool} ${detail.isError ? "执行失败" : "已结束"}`;
}

function renderTask(task) {
  details = task;
  element("empty-detail").hidden = Boolean(task);
  element("task-info").hidden = !task;
  const status = element("status");
  status.hidden = !task;
  element("cancel").hidden = !task || !["queued", "running"].includes(task.status);
  element("retry").hidden = !task || !["failed", "cancelled"].includes(task.status);
  if (!task) return;
  status.dataset.status = task.status;
  status.textContent = labels[task.status];
  element("prompt").textContent = task.text;
  element("result-section").hidden = !task.result && !task.error;
  element("result").textContent = task.result ?? task.error ?? "";
  element("result").className = task.error ? "error" : "";
  element("timeline").replaceChildren(...task.events.slice().reverse().map((event) => {
    const item = document.createElement("li");
    const time = document.createElement("time");
    time.className = "muted meta";
    time.dateTime = event.at;
    time.textContent = `${new Date(event.at).toLocaleTimeString()} · `;
    item.append(time, eventText(event));
    return item;
  }));
  element("empty-files").hidden = task.files.length > 0;
  element("files").replaceChildren(...task.files.map((file) => {
    const item = document.createElement("li");
    item.className = "row spread";
    const name = document.createElement("span");
    name.textContent = `${file.path} · ${(file.size / 1024).toFixed(1)} KB`;
    const controls = document.createElement("div");
    controls.className = "row";
    if (file.size <= 256 * 1024 && /\.(txt|md|csv|tsv|json|jsonl|log|html?|svg|xml|yaml|yml)$/i.test(file.path)) {
      controls.append(fileButton(task.id, file.path, true));
    }
    controls.append(fileButton(task.id, file.path, false));
    item.append(name, controls);
    return item;
  }));
}

function fileButton(id, path, preview) {
  const button = document.createElement("button");
  button.textContent = preview ? "预览文本" : "下载";
  button.onclick = () => perform(button, async () => {
    const response = await request(`/api/tasks/${id}/file?path=${encodeURIComponent(path)}&preview=${+preview}`);
    if (preview) {
      element("preview-name").textContent = path;
      element("preview-content").textContent = await response.text();
      element("preview").showModal();
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = path.split("/").at(-1);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  });
  return button;
}

async function refresh({ list = true, detail = true } = {}) {
  const version = ++refreshVersion;
  const id = selected;
  const [tasks, task] = await Promise.all([
    list && request("/api/tasks").then((res) => res.json()),
    detail && id && request(`/api/tasks/${encodeURIComponent(id)}`).then((res) => res.json())
  ]);
  if (version !== refreshVersion) return;
  if (tasks) renderList(tasks);
  if (detail) renderTask(task);
}

function select(id) {
  selected = id;
  const url = new URL(location.href);
  url.searchParams.set("task", id);
  history.replaceState(null, "", url);
  renderTask(null);
  void refresh().catch(showError);
}

function connectEvents() {
  clearTimeout(reconnect);
  clearTimeout(heartbeat);
  element("connection").textContent = "正在连接实时进度";
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const connection = new WebSocket(`${protocol}//${location.host}/events`);
  socket = connection;
  function resetHeartbeat() {
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => connection.close(), 35_000);
  }
  resetHeartbeat();
  connection.onopen = () => connection.send(token);
  connection.onmessage = (event) => {
    if (socket !== connection) return;
    resetHeartbeat();
    const data = JSON.parse(event.data);
    if (data.type === "ready") {
      element("connection").textContent = "实时连接";
      void refresh().catch(showError);
    } else if (data.type === "changed" && !refreshTimer) {
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refresh().catch(showError);
      }, 150);
    }
  };
  connection.onclose = (event) => {
    if (socket !== connection) return;
    clearTimeout(heartbeat);
    if (event.code === 4001) {
      disconnect();
      showError(new Error("访问密钥无效，请重新连接。"));
      return;
    }
    element("connection").textContent = "连接中断，正在重连";
    reconnect = setTimeout(connectEvents, 1500);
  };
}

function disconnect() {
  const connection = socket;
  socket = undefined;
  connection?.close();
  clearTimeout(heartbeat);
  clearTimeout(reconnect);
  clearTimeout(refreshTimer);
  refreshTimer = undefined;
  refreshVersion += 1;
  token = "";
  sessionStorage.removeItem("stupidTaskToken");
  element("board").hidden = true;
  element("disconnect").hidden = true;
  element("login").hidden = false;
  element("connection").textContent = "未连接";
  renderList([]);
  renderTask(null);
}

async function enter(value) {
  token = value;
  const tasks = await request("/api/tasks").then((res) => res.json());
  if (selected && !tasks.some((task) => task.id === selected)) {
    selected = null;
    history.replaceState(null, "", location.pathname);
  }
  element("token").value = "";
  element("login").hidden = true;
  element("board").hidden = false;
  element("disconnect").hidden = false;
  sessionStorage.setItem("stupidTaskToken", token);
  renderList(tasks);
  connectEvents();
  await refresh();
}

async function perform(button, action) {
  button.disabled = true;
  showError();
  try {
    await action();
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
}

element("login").onsubmit = (event) => {
  event.preventDefault();
  void perform(event.submitter, () => enter(element("token").value.trim()));
};
element("compose").onsubmit = (event) => {
  event.preventDefault();
  const input = element("task-text");
  void perform(event.submitter, async () => {
    const response = await request("/api/tasks", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: input.value })
    });
    input.value = "";
    select((await response.json()).id);
  });
};
element("cancel").onclick = (event) => void perform(event.currentTarget, async () => {
  await request(`/api/tasks/${details.id}/cancel`, { method: "POST" });
  await refresh();
});
element("retry").onclick = (event) => void perform(event.currentTarget, async () => {
  const response = await request(`/api/tasks/${details.id}/retry`, { method: "POST" });
  select((await response.json()).id);
});
element("disconnect").onclick = disconnect;
element("close-preview").onclick = () => element("preview").close();
const savedToken = sessionStorage.getItem("stupidTaskToken");
if (savedToken) void enter(savedToken).catch((error) => {
  disconnect();
  showError(error);
});
