"use strict";

/* =========================================================================
 * 远程任务台 · 前端
 * 数据全部来自 host 端 TaskBoard 的真实接口：
 *   GET  /api/sessions             会话列表（含各自的消息概要）
 *   POST /api/sessions             新建网页会话
 *   GET  /api/artifacts            全部制品（带所属会话与消息）
 *   GET  /api/tasks                任务列表
 *   POST /api/tasks                提交任务（可带 sessionId）
 *   GET  /api/tasks/:id            任务详情（含事件与 files）
 *   POST /api/tasks/:id/steer      追加指令到正在运行的回合
 *   POST /api/tasks/:id/cancel     取消
 *   POST /api/tasks/:id/retry      重试
 *   GET  /api/tasks/:id/file?path=&preview=1  制品预览 / 下载
 *   GET  /api/system              本机 CPU / 内存 / 硬盘占用
 *   WS   /events                   实时变更通知
 * 远程模式使用 WebRTC 数据通道；不包含终端和触控接管。
 * ========================================================================= */

const $ = (id) => document.getElementById(id);
const HTML = document.documentElement;
const SVG_NS = "http://www.w3.org/2000/svg";
const TOKEN_KEY = "stupidTaskToken";
const BRAND_KEY = "stupidTaskBrand";
const THEME_KEY = "stupidTaskTheme";
const TEXT_PREVIEW_MAX = 1024 * 1024;
const HTML_PREVIEW_MAX = 2 * 1024 * 1024;
const MEDIA_PREVIEW_MAX = 15 * 1024 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const HTML_EXT = /\.html?$/i;
const MARKDOWN_EXT = /\.(md|markdown)$/i;
const SVG_EXT = /\.svg$/i;
const AUDIO_EXT = /\.(mp3|m4a)$/i;
const SOURCE_EXT = /\.(txt|log|csv|tsv|json|jsonl|xml|yaml|yml|css|js|mjs|ts|tsx|py|sh|toml|ini|md|markdown|html?|svg)$/i;

const STATUS = {
  queued: "排队中",
  running: "运行中",
  cancelling: "正在取消",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消"
};

const BRANDS = {
  veloce: {
    name: "Veloce", letter: "v", tag: "极速 · 低延迟流",
    slogan: "High-Velocity Agent OS", cue: "Veloce Cue"
  },
  tactus: {
    name: "Tactus", letter: "t", tag: "触感 · 远程触控",
    slogan: "Touch & Takeover Workspace", cue: "Tactus Cue"
  },
  dextra: {
    name: "Dextra", letter: "d", tag: "拉丁语 · 灵巧之手",
    slogan: "Dexterous Cloud Agent", cue: "Dextra Cue"
  }
};

const TABS = {
  screen: { label: "屏幕", title: "屏幕 · 省流遥测" },
  artifacts: { label: "制品", title: "制品" },
  files: { label: "文件", title: "文件" },
  log: { label: "日志", title: "运行日志" }
};

const PANES = ["chat", "screen", "artifacts", "files", "log"];

const state = {
  token: "",
  sessions: [],
  tasks: [],
  task: null,
  selectedId: null,
  sessionId: null,
  streamTaskIds: [],
  expandedCalls: new Set(),
  /** 运行日志里手动展开的详情，键为事件 seq */
  expandedLogs: new Set(),
  details: new Map(),
  animatedTurns: new Set(),
  animatedCalls: new Set(),
  brand: "veloce",
  theme: "light",
  sim: "desktop",
  layout: "wide",
  tab: "screen",
  pane: "chat",
  socket: null,
  reconnect: null,
  heartbeat: null,
  refreshTimer: null,
  refreshVersion: 0,
  tickTimer: null,
  connected: false,
  taskListOpen: false,
  roadmapOpen: true,
  sysOpen: false,
  sysTimer: null,
  sysBusy: false,
  sysOpen: false,
  sysTimer: null,
  sysBusy: false,
  paletteOpen: false,
  paletteItems: [],
  paletteIndex: 0,
  fileCache: new Map(),
  previewModes: { artifact: null, file: null },
  viewerOpen: false,
  viewerKind: "artifact",
  viewerReturnFocus: null,
  viewerImageActual: false,
  artifactFiles: [],
  artifactScope: "session",
  artifactTaskId: null,
  artifactPath: null,
  filePath: null,
  streamTaskId: null,
  enterVersion: 0
};

const SESSION_KEY = "stupidTaskSession";

/* ------------------------------ 基础工具 ------------------------------ */

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function iconEl(name, className) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", className || "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", "#i-" + name);
  svg.appendChild(use);
  return svg;
}

function clear(node) {
  if (node) node.replaceChildren();
}

function readStore(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStore(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 隐私模式下忽略 */ }
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return pad2(date.getHours()) + ":" + pad2(date.getMinutes());
}

function formatClockSeconds(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
}

function formatDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) + " " + formatClock(iso);
}

function formatSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(size < 10 * 1024 ? 1 : 0) + " KB";
  return (size / 1024 / 1024).toFixed(1) + " MB";
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return total + " 秒";
  if (total < 3600) return Math.floor(total / 60) + " 分 " + pad2(total % 60) + " 秒";
  return Math.floor(total / 3600) + " 时 " + pad2(Math.floor((total % 3600) / 60)) + " 分";
}

function truncate(text, length) {
  const value = String(text == null ? "" : text);
  return value.length > length ? value.slice(0, length) + "…" : value;
}

function firstLine(text) {
  return String(text == null ? "" : text).trim().split(/\r?\n/)[0] || "";
}

function statusLabel(status) {
  return STATUS[status] || status || "未知";
}

function isActive(status) {
  return status === "queued" || status === "running" || status === "cancelling";
}

function fileFolder(path) {
  const index = path.lastIndexOf("/");
  return index === -1 ? "./" : path.slice(0, index) + "/";
}

function fileExt(path) {
  const name = path.split("/").pop() || path;
  const index = name.lastIndexOf(".");
  if (index <= 0) return "file";
  return name.slice(index + 1, index + 5).toUpperCase();
}

/* ------------------------------ 提示 ------------------------------ */

let toastTimer;
function showToast(message, kind) {
  const toast = $("toast");
  $("toastText").textContent = message;
  toast.dataset.kind = kind || "success";
  const use = $("toastIcon").querySelector("use");
  if (use) use.setAttribute("href", kind === "error" ? "#i-alert" : "#i-check-circle");
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
}

function announce(message) {
  $("announcer").textContent = message;
}

function showLoginError(message) {
  const node = $("loginError");
  node.textContent = message || "";
  node.hidden = !message;
}

function setLoginProgress(message) {
  const busy = Boolean(message);
  $("loginForm").setAttribute("aria-busy", String(busy));
  $("loginSubmit").disabled = busy;
  $("tokenInput").disabled = busy;
  $("loginSpinner").hidden = !busy;
  $("loginArrow").hidden = busy;
  $("loginSubmitLabel").textContent = busy ? "连接中…" : "连接任务台";
  $("loginStatus").textContent = message || "";
  $("loginStatus").hidden = !busy;
}

/* ------------------------------ 主题 / 品牌 / 预览尺寸 ------------------------------ */

function applyTheme(theme, options) {
  const opts = options || {};
  const value = theme === "dark" ? "dark" : "light";
  state.theme = value;
  HTML.dataset.theme = value;
  const iconName = value === "dark" ? "sun" : "moon";
  const label = value === "dark" ? "切换到白昼主题" : "切换到暗夜主题";
  ["themeIcon", "loginThemeIcon"].forEach((id) => {
    const node = $(id);
    const use = node && node.querySelector("use");
    if (use) use.setAttribute("href", "#i-" + iconName);
  });
  ["themeBtn", "loginThemeBtn"].forEach((id) => {
    const node = $(id);
    if (node) { node.setAttribute("aria-label", label); node.title = label; }
  });
  if (opts.persist !== false) writeStore(THEME_KEY, value);
  if (opts.announce !== false) showToast(value === "dark" ? "已切换到深邃暗夜主题" : "已切换到温润白昼主题");
}

function applyBrand(key, options) {
  const opts = options || {};
  const id = BRANDS[key] ? key : "veloce";
  const brand = BRANDS[id];
  state.brand = id;
  HTML.dataset.brand = id;
  document.title = brand.name + " · 远程任务台";

  ["brandMark", "loginMark", "loginBrandMark"].forEach((nodeId) => {
    const node = $(nodeId);
    if (node) node.textContent = brand.letter;
  });
  $("brandName").textContent = brand.name;
  $("brandTag").textContent = brand.tag;
  $("brandSlogan").textContent = brand.slogan + " · 品牌预览";
  $("loginBrandName").textContent = brand.name;
  $("loginBrandSlogan").textContent = brand.slogan;
  $("cueLabel").textContent = brand.cue;
  $("wsName").textContent = brand.name + " 工作区";
  $("statusBrand").textContent = brand.name + " · 远程任务台";
  updatePlaceholder();
  document.querySelectorAll("[data-brand-option]").forEach((button) => {
    button.setAttribute("aria-checked", String(button.dataset.brandOption === id));
  });
  if (opts.persist !== false) writeStore(BRAND_KEY, id);
  updateWorkspaceTitle();
  if (opts.announce !== false) {
    showToast("已切换品牌预览：" + brand.name + "（" + brand.tag + "）");
    announce("品牌预览切换为 " + brand.name);
  }
}

function applySim(sim, options) {
  const opts = options || {};
  const value = ["desktop", "pad", "mobile"].includes(sim) ? sim : "desktop";
  state.sim = value;
  HTML.dataset.sim = value;
  document.querySelectorAll("[data-sim-btn]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.simBtn === value));
  });
  updateLayout();
  if (opts.announce) {
    const labels = { desktop: "桌面预览", pad: "Pad 预览", mobile: "手机预览" };
    showToast("已切换到" + labels[value]);
  }
}

function updateLayout() {
  const previous = state.layout;
  const compact = state.sim !== "desktop" || window.matchMedia("(max-width: 1023px)").matches;
  state.layout = compact ? "compact" : "wide";
  HTML.dataset.layout = state.layout;
  if (state.layout === "wide" && !PANES.includes(state.pane)) state.pane = "chat";
  if (previous !== state.layout) setRoadmapOpen(state.layout === "wide");
  if (state.layout === "compact" && window.matchMedia("(max-height: 520px)").matches) setRoadmapOpen(false);
  syncPaneUI();
  updateWorkspaceTitle();
  updatePlaceholder();
  $("boardView").dataset.pane = state.layout === "compact" ? state.pane : "chat";
}

function updatePlaceholder() {
  const brand = BRANDS[state.brand].name;
  $("promptInput").placeholder = state.layout === "compact"
    ? "向 " + brand + " 下达指令…"
    : "向 " + brand + " 下达指令，Enter 发送，Shift+Enter 换行";
}

function setRoadmapOpen(open) {
  state.roadmapOpen = Boolean(open);
  $("roadmapToggle").setAttribute("aria-expanded", String(state.roadmapOpen));
  $("roadmapList").hidden = !state.roadmapOpen;
  if (state.roadmapOpen) $("roadmapList").style.display = "";
  else $("roadmapList").style.display = "none";
}

function syncPaneUI() {
  document.querySelectorAll("[data-pane-target]").forEach((button) => {
    if (button.dataset.paneTarget === state.pane) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function updateWorkspaceTitle() {
  const title = state.layout === "compact" ? TABS[state.tab].title : BRANDS[state.brand].name + " 工作区";
  $("wsName").textContent = title;
}

/* ------------------------------ API ------------------------------ */

async function request(url, options) {
  const opts = options || {};
  const response = await (window.stupidRemote ? window.stupidRemote.fetch : fetch)(url, {
    ...opts,
    headers: { Authorization: "Bearer " + state.token, ...(opts.headers || {}) }
  });
  if (!response.ok) {
    let message = "请求失败（" + response.status + "）";
    try {
      const data = await response.json();
      if (data && typeof data.error === "string" && data.error) message = data.error;
    } catch { /* 非 JSON 响应 */ }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response;
}

const compactDesktopDock = matchMedia("(max-width: 720px)");
let desktopPreviewGeneration = 0;
let desktopPreviewTimer;
let desktopPreviewUrl;
let desktopFramePending = false;

function setDesktopAvailability(enabled, message) {
  $("desktopBtn").hidden = !enabled;
  $("desktopDock").hidden = !enabled;
  $("desktopCardBtn").hidden = !enabled;
  $("desktopCardBadge").textContent = enabled ? "只读预览" : message;
  $("desktopCardNote").textContent = enabled
    ? "点击查看桌面，展开后约每两秒刷新一帧。"
    : message === "暂时无法检测"
      ? "暂时无法确认桌面状态，重新连接后可再试。"
      : "桌面预览仅在启用了 Celesto 的实例上可用。";
  if (enabled) scheduleDesktopFrame();
}

function resetDesktopPreview() {
  desktopPreviewGeneration += 1;
  clearTimeout(desktopPreviewTimer);
  desktopFramePending = false;
  if (desktopPreviewUrl) URL.revokeObjectURL(desktopPreviewUrl);
  desktopPreviewUrl = undefined;
  for (const id of ["desktopDockImage", "desktopPreviewImage"]) {
    $(id).removeAttribute("src");
    $(id).hidden = true;
  }
}

function shouldRefreshDesktop() {
  return !$("desktopDock").hidden && !document.hidden &&
    ($("desktopPreview").open || !compactDesktopDock.matches);
}

function scheduleDesktopFrame(delay = 0) {
  clearTimeout(desktopPreviewTimer);
  if (!desktopFramePending && shouldRefreshDesktop()) {
    desktopPreviewTimer = setTimeout(refreshDesktopFrame, delay);
  }
}

async function refreshDesktopFrame() {
  if (!shouldRefreshDesktop() || desktopFramePending) return;
  const generation = desktopPreviewGeneration;
  desktopFramePending = true;
  try {
    const frame = await request("/api/desktop/frame").then((response) => response.blob());
    if (generation !== desktopPreviewGeneration || !shouldRefreshDesktop()) return;
    if (desktopPreviewUrl) URL.revokeObjectURL(desktopPreviewUrl);
    desktopPreviewUrl = URL.createObjectURL(frame);
    for (const id of ["desktopDockImage", "desktopPreviewImage"]) {
      $(id).src = desktopPreviewUrl;
      $(id).hidden = false;
    }
    $("desktopPreviewStatus").textContent = "更新于 " + new Date().toLocaleTimeString();
    $("desktopPreviewStatus").title = $("desktopPreviewStatus").textContent;
  } catch (error) {
    if (generation !== desktopPreviewGeneration) return;
    $("desktopPreviewStatus").textContent = error.message || "暂时无法获取桌面画面。";
    $("desktopPreviewStatus").title = $("desktopPreviewStatus").textContent;
  } finally {
    if (generation === desktopPreviewGeneration) {
      desktopFramePending = false;
      scheduleDesktopFrame(desktopLease ? 650 : $("desktopPreview").open ? 2000 : 8000);
    }
  }
}

function openDesktopPreview() {
  const dialog = $("desktopPreview");
  if ($("desktopDock").hidden || dialog.open) return;
  if (!desktopPreviewUrl) $("desktopPreviewStatus").textContent = "正在获取桌面画面…";
  dialog.showModal();
  scheduleDesktopFrame();
}

let desktopLease;
let desktopControlVersion = 0;
let desktopHeartbeat;
let desktopInputQueue = [];
let desktopInputPending = false;
let desktopPointer;
let desktopClick;
let desktopClickTimer;
let desktopMaintenancePending = false;

function desktopControl(body, token = state.token) {
  return request("/api/desktop/control", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body)
  }).then((response) => response.json());
}

function setDesktopControlStatus(message) {
  $("desktopControlStatus").textContent = message;
  $("desktopControlStatus").title = message;
  $("desktopControlStatus").hidden = !message;
}

async function runDesktopMaintenance(button) {
  $("desktopTools").open = false;
  if (desktopMaintenancePending || desktopInputPending) {
    setDesktopControlStatus("请等待当前桌面操作完成。");
    return;
  }
  const action = button.dataset.desktopMaintenance;
  if (!window.confirm(action === "restart-browser"
    ? "重启 Chromium 会关闭并重新打开浏览器。请先保存页面中尚未提交的内容。"
    : "重启窗口管理器可能短暂影响窗口操作。确定继续吗？")) return;

  flushDesktopClick();
  if (desktopInputPending) {
    setDesktopControlStatus("请等待当前桌面操作完成。");
    return;
  }
  desktopMaintenancePending = true;
  const version = desktopPreviewGeneration;
  const buttons = document.querySelectorAll("[data-desktop-maintenance]");
  buttons.forEach((item) => { item.disabled = true; });
  setDesktopControlStatus("正在执行：" + button.textContent);
  try {
    await desktopControl({ action, lease: desktopLease });
    if (version !== desktopPreviewGeneration || !$("desktopPreview").open) return;
    setDesktopControlStatus(button.textContent + "完成。");
    scheduleDesktopFrame();
  } catch (error) {
    if (version === desktopPreviewGeneration && $("desktopPreview").open) setDesktopControlStatus(error.message);
  } finally {
    desktopMaintenancePending = false;
    buttons.forEach((item) => { item.disabled = false; });
  }
}

function releaseDesktopControl(message = "") {
  desktopControlVersion += 1;
  const current = desktopLease;
  desktopLease = undefined;
  clearInterval(desktopHeartbeat);
  clearTimeout(desktopClickTimer);
  desktopClick = undefined;
  desktopInputQueue = [];
  desktopInputPending = false;
  desktopPointer = undefined;
  delete $("desktopPreviewImage").dataset.controlling;
  delete $("desktopPreview").dataset.controlling;
  $("desktopPreviewMode").textContent = "只读预览";
  $("desktopControlLabel").textContent = "接管 Agent 桌面";
  $("desktopControlBtn").classList.add("accent");
  $("desktopControlBtn").disabled = false;
  setDesktopControlStatus(message);
  if (current) void desktopControl({ action: "release", lease: current }, state.token).catch(() => {});
}

async function toggleDesktopControl() {
  if (desktopLease) {
    releaseDesktopControl("已交还桌面。");
    return;
  }
  const version = ++desktopControlVersion;
  const token = state.token;
  const button = $("desktopControlBtn");
  button.disabled = true;
  setDesktopControlStatus("正在申请接管…");
  try {
    const { lease } = await desktopControl({ action: "acquire" }, token);
    if (version !== desktopControlVersion || !$("desktopPreview").open || document.hidden) {
      await desktopControl({ action: "release", lease }, token).catch(() => {});
      return;
    }
    desktopLease = lease;
    $("desktopPreview").dataset.controlling = "true";
    $("desktopPreviewMode").textContent = "你正在控制";
    $("desktopControlLabel").textContent = "交还控制";
    button.classList.remove("accent");
    $("desktopPreviewImage").dataset.controlling = "true";
    $("desktopPreviewImage").focus();
    setDesktopControlStatus("点击画面操作 · Shift + Esc 交还");
    scheduleDesktopFrame();
    desktopHeartbeat = setInterval(() => {
      void desktopControl({ action: "renew", lease }, token).catch((error) => {
        if (version === desktopControlVersion) releaseDesktopControl(error.message);
      });
    }, 5000);
  } catch (error) {
    if (version === desktopControlVersion) setDesktopControlStatus(error.message);
  } finally {
    if (version === desktopControlVersion) button.disabled = false;
  }
}

function queueDesktopInput(event) {
  if (!desktopLease || desktopMaintenancePending || desktopInputQueue.length >= 64) return;
  desktopInputQueue.push(event);
  void sendDesktopInput();
}

async function sendDesktopInput() {
  if (!desktopLease || desktopInputPending || !desktopInputQueue.length) return;
  const version = desktopControlVersion;
  desktopInputPending = true;
  try {
    await desktopControl({ action: "input", lease: desktopLease, events: desktopInputQueue.splice(0, 16) });
    if (version === desktopControlVersion) scheduleDesktopFrame();
  } catch (error) {
    if (version === desktopControlVersion) releaseDesktopControl(error.message);
  } finally {
    if (version === desktopControlVersion) {
      desktopInputPending = false;
      void sendDesktopInput();
    }
  }
}

function flushDesktopClick() {
  clearTimeout(desktopClickTimer);
  const click = desktopClick;
  desktopClick = undefined;
  if (click) queueDesktopInput(click);
}

function desktopClickAt(point, button) {
  const click = { type: "click", ...point, button };
  if (button === 1 && desktopClick && Math.hypot(point.x - desktopClick.x, point.y - desktopClick.y) < 150) {
    clearTimeout(desktopClickTimer);
    desktopClick = undefined;
    queueDesktopInput({ ...click, count: 2 });
    return;
  }
  flushDesktopClick();
  if (button !== 1) {
    queueDesktopInput(click);
    return;
  }
  desktopClick = click;
  desktopClickTimer = setTimeout(flushDesktopClick, 260);
}

function desktopPoint(event) {
  const image = $("desktopPreviewImage");
  const rect = image.getBoundingClientRect();
  const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const normalize = (offset, size) => Math.round(10000 * Math.max(0, Math.min(1, offset / size)));
  return {
    x: normalize(event.clientX - rect.left - (rect.width - width) / 2, width),
    y: normalize(event.clientY - rect.top - (rect.height - height) / 2, height)
  };
}

const desktopKeys = {
  Enter: "Return", Backspace: "BackSpace", Tab: "Tab", Escape: "Escape", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down",
  PageUp: "Page_Up", PageDown: "Page_Down", " ": "space"
};

function bindDesktopInput() {
  const image = $("desktopPreviewImage");
  $("desktopControlBtn").addEventListener("click", toggleDesktopControl);
  $("desktopRefreshBtn").addEventListener("click", () => {
    $("desktopTools").open = false;
    scheduleDesktopFrame();
  });
  document.querySelectorAll("[data-desktop-maintenance]").forEach((button) => {
    button.addEventListener("click", () => void runDesktopMaintenance(button));
  });
  image.addEventListener("contextmenu", (event) => {
    if (desktopLease) event.preventDefault();
  });
  image.addEventListener("pointerdown", (event) => {
    if (!desktopLease || event.button > 2 || !image.naturalWidth || desktopPointer) return;
    event.preventDefault();
    image.focus();
    image.setPointerCapture(event.pointerId);
    desktopPointer = { id: event.pointerId, button: [1, 2, 3][event.button], point: desktopPoint(event),
      clientX: event.clientX, clientY: event.clientY };
  });
  image.addEventListener("pointercancel", (event) => {
    if (desktopPointer?.id === event.pointerId) desktopPointer = undefined;
  });
  image.addEventListener("pointerup", (event) => {
    if (!desktopLease || desktopPointer?.id !== event.pointerId) return;
    const start = desktopPointer;
    desktopPointer = undefined;
    const end = desktopPoint(event);
    if (start.button === 1 && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 5) {
      flushDesktopClick();
      queueDesktopInput({ type: "drag", ...start.point, endX: end.x, endY: end.y });
    } else {
      desktopClickAt(end, start.button);
    }
  });
  image.addEventListener("wheel", (event) => {
    if (!desktopLease || !image.naturalWidth || !event.deltaY) return;
    event.preventDefault();
    flushDesktopClick();
    queueDesktopInput({ type: "scroll", ...desktopPoint(event), steps: Math.sign(event.deltaY) * 2 });
  }, { passive: false });
  image.addEventListener("keydown", (event) => {
    if (!desktopLease) return;
    if (event.key === "Escape" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      releaseDesktopControl("已交还桌面。");
      $("desktopControlBtn").focus();
      return;
    }
    const character = Array.from(event.key);
    const key = desktopKeys[event.key] || (/^(?:[a-zA-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(event.key)
      ? event.key : character.length === 1 ? "U" + event.key.codePointAt(0).toString(16).padStart(4, "0") : "");
    if (!key) return;
    event.preventDefault();
    event.stopPropagation();
    const modifiers = [event.ctrlKey && "ctrl", event.altKey && "alt", event.metaKey && "super",
      event.shiftKey && (character.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) && "shift"];
    flushDesktopClick();
    queueDesktopInput({ type: "key", key: [...modifiers.filter(Boolean), key].join("+") });
  });
}

function apiSessions() {
  return request("/api/sessions").then((response) => response.json());
}

function apiCreateSession() {
  return request("/api/sessions", { method: "POST" }).then((response) => response.json());
}

function apiTasks() {
  return request("/api/tasks").then((response) => response.json());
}

function apiTask(id) {
  return request("/api/tasks/" + encodeURIComponent(id)).then((response) => response.json());
}

let modelCatalog;
let modelRef = "", thinkingLevel = "off", settingsSection = "";
const thinkingLabels = {
  off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大"
};

function selectedModel() {
  return modelCatalog?.models.find((model) => model.ref === modelRef);
}

function updateSettings() {
  const model = selectedModel();
  const name = model?.name || modelCatalog?.defaultModel || "主机默认模型";
  const level = thinkingLabels[thinkingLevel];
  $("modelValue").textContent = name;
  $("thinkingValue").textContent = level;
  $("settingsSummary").textContent = name + " · " + level;
  $("composerSettings").title = "模型与思考等级：" + name + " · " + level;
}

function positionSettings() {
  const popover = $("modelSettings");
  const anchor = $("composerSettings").getBoundingClientRect();
  const stacked = window.innerWidth < 570;
  popover.toggleAttribute("data-stacked", stacked);
  $("settingsMain").hidden = stacked && Boolean(settingsSection);
  $("settingsChoices").hidden = !settingsSection;
  popover.style.setProperty("--settings-height", Math.max(44, Math.floor(anchor.top - 16)) + "px");
  popover.style.bottom = Math.max(8, window.innerHeight - anchor.top + 7) + "px";
  popover.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - popover.offsetWidth - 8)) + "px";
}

function filterModelChoices() {
  const query = $("settingsSearch").value.trim().toLowerCase();
  let visible = 0;
  for (const option of $("settingsOptions").children) {
    option.hidden = settingsSection === "model" && !option.dataset.search.includes(query);
    if (!option.hidden) visible += 1;
  }
  $("settingsEmpty").hidden = settingsSection !== "model" || Boolean(visible);
}

function showSettingsSection(section) {
  const search = $("settingsSearch");
  if (section !== settingsSection) search.value = "";
  settingsSection = section;
  search.hidden = section !== "model";
  const choices = $("settingsOptions");
  choices.replaceChildren();
  const triggers = $("settingsMain").querySelectorAll("[data-setting]");
  triggers.forEach((button) => button.setAttribute("aria-expanded", String(button.dataset.setting === section)));
  if (section) {
    const model = selectedModel();
    const modelChoices = (modelCatalog?.models ?? []).map((item) => [item.ref, item.name || item.ref]);
    if (section === "model" && !modelChoices.some(([ref]) => ref === modelCatalog.defaultModel)) {
      modelChoices.unshift(["", modelCatalog.defaultModel || "主机默认模型"]);
    }
    const options = section === "model" ? modelChoices
      : (model?.levels ?? ["off"]).map((level) => [level, thinkingLabels[level]]);
    const current = section === "model" ? modelRef : thinkingLevel;
    for (const [value, label] of options) {
      const option = make("button", "settings-option");
      option.type = "button";
      option.title = section === "model" ? value || label : label;
      const provider = section === "model" && value ? value.split(":", 1)[0] : "";
      option.dataset.search = (label + " " + value).toLowerCase();
      option.appendChild(make("span", null, provider ? label + " · " + provider : label));
      option.setAttribute("aria-pressed", String(current === value));
      if (current === value) option.appendChild(iconEl("check"));
      option.addEventListener("click", () => {
        if (section === "model" && modelRef !== value) {
          modelRef = value;
          thinkingLevel = selectedModel()?.thinkingLevel ?? "off";
        } else if (section === "thinking") thinkingLevel = value;
        updateSettings();
        $("modelSettings").hidePopover();
        $("composerSettings").focus();
      });
      choices.appendChild(option);
    }
  }
  filterModelChoices();
  positionSettings();
  if (section === "model" && document.activeElement === search) return;
  if (section) (choices.querySelector('[aria-pressed="true"]') || choices.firstElementChild)?.focus();
}

async function loadModelCatalog(version, preserveSelection = false) {
  try {
    const catalog = await request("/api/tasks/models").then((response) => response.json());
    if (version !== state.enterVersion) return;
    if (preserveSelection && JSON.stringify(modelCatalog) === JSON.stringify(catalog)) return;
    modelCatalog = catalog;
    const keep = preserveSelection && Boolean(selectedModel());
    if (!keep) {
      modelRef = catalog.models.some((model) => model.ref === catalog.defaultModel) ? catalog.defaultModel : "";
    }
    const model = selectedModel();
    if (!keep || !model?.levels.includes(thinkingLevel)) thinkingLevel = model?.thinkingLevel ?? "off";
    updateSettings();
    $("composerSettings").hidden = !catalog.models.length;
    if ($("modelSettings").matches(":popover-open")) {
      if (!catalog.models.length) $("modelSettings").hidePopover();
      else showSettingsSection(settingsSection);
    }
  } catch (error) {
    if (version === state.enterVersion && error.status === 503) showToast(error.message, "error");
  }
}

function apiSubmit(text, sessionId, attachments, selection) {
  const body = JSON.stringify({ text, sessionId: sessionId || undefined, ...selection,
    attachments: attachments.length ? attachments : undefined });
  if (attachments.length && new TextEncoder().encode(body).length > 16 * 1024 * 1024) {
    throw new Error("消息体积超过 16 MB，请减少附件后再发送。");
  }
  return request("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    chunked: attachments.length > 0 && body.length > 16_000
  }).then((response) => response.json());
}

const DOCUMENT_EXT = /\.(docx?|docm|xlsx?|xlsm|xlsb|pptx?|pptm|ppsx?|ppsm|pot|odt|ods|odp|rtf|epub|csv|pdf|md|markdown)$/i;
let draftFiles = [];

function renderDraftFiles() {
  const draft = $("attachmentDraft");
  draft.hidden = !draftFiles.length;
  draft.replaceChildren(...draftFiles.map((file) => {
    const chip = make("span", "attachment-chip");
    const name = make("span", null, file.name);
    name.title = file.name;
    const remove = make("button", null, "×");
    remove.type = "button";
    remove.setAttribute("aria-label", "移除 " + file.name);
    remove.disabled = submittingPrompt;
    remove.addEventListener("click", () => {
      draftFiles = draftFiles.filter((item) => item !== file);
      renderDraftFiles();
      $("attachBtn").focus();
    });
    chip.append(name, remove);
    return chip;
  }));
  renderComposerState();
}

function addDraftFiles(files) {
  if (submittingPrompt) return;
  const next = [...draftFiles, ...files];
  if (next.length > 6 || next.reduce((sum, file) => sum + file.size, 0) > 8 * 1024 * 1024) {
    showToast("每条消息最多 6 个附件，原件合计不超过 8 MB。", "error");
    return;
  }
  const invalid = next.find((file) => !file.size);
  if (invalid) {
    showToast("文件为空：" + invalid.name, "error");
    return;
  }
  draftFiles = next;
  renderDraftFiles();
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取文件"));
    reader.readAsDataURL(file);
  });
}

function convertDocument(worker, file) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("文档转换超时")), 45_000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.error) reject(new Error(data.error));
      else resolve(data.markdown);
    };
    worker.onerror = () => {
      clearTimeout(timer);
      reject(new Error("无法加载文档转换器"));
    };
    worker.postMessage(file);
  });
}

async function prepareAttachments(files) {
  let worker, markdownBytes = 0;
  const attachments = [];
  try {
    for (const file of files) {
      try {
        const name = file.name.replace(/[<>:"|?*\x00-\x1f\x7f/\\]/g, "_");
        if (new TextEncoder().encode(name).length > 200) throw new Error("文件名过长");
        const attachment = { name, data: await readFileBase64(file) };
        if (DOCUMENT_EXT.test(name) && !MARKDOWN_EXT.test(name)) {
          worker ??= new Worker("/document-worker.js", { type: "module" });
          attachment.markdown = await convertDocument(worker, file);
          markdownBytes += new TextEncoder().encode(attachment.markdown).length;
          if (markdownBytes > 2 * 1024 * 1024) throw new Error("转换后的 Markdown 合计超过 2 MB");
        }
        attachments.push(attachment);
      } catch (error) {
        throw new Error(file.name + "：" + error.message);
      }
    }
    return attachments;
  } finally {
    worker?.terminate();
  }
}

function apiSteer(id, text) {
  return request("/api/tasks/" + encodeURIComponent(id) + "/steer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text })
  });
}

function apiCancel(id, queuedOnly) {
  return request("/api/tasks/" + encodeURIComponent(id) + "/cancel" + (queuedOnly ? "?queued=1" : ""), { method: "POST" });
}

function apiRetry(id) {
  return request("/api/tasks/" + encodeURIComponent(id) + "/retry", { method: "POST" })
    .then((response) => response.json());
}

function apiSystem() {
  return request("/api/system").then((response) => response.json());
}

/* ------------------------------ 连接状态 ------------------------------ */

function setConnection(text, live) {
  const changed = state.lastConnectionText !== text;
  state.lastConnectionText = text;
  state.connected = live === true;
  if (changed && state.token) announce("连接状态：" + text);
  ["topConnText", "chatConnText"].forEach((id) => {
    const node = $(id);
    if (node) node.textContent = text;
  });
  ["topConnDot", "chatConnDot"].forEach((id) => {
    const node = $(id);
    if (!node) return;
    if (live === true) node.dataset.live = "true";
    else if (live === "connecting") node.dataset.live = "connecting";
    else delete node.dataset.live;
  });
}

function updateTaskUrl() {
  const url = new URL(location.href);
  if (state.selectedId) url.searchParams.set("task", state.selectedId);
  else url.searchParams.delete("task");
  if (state.sessionId) url.searchParams.set("session", state.sessionId);
  else url.searchParams.delete("session");
  history.replaceState(null, "", url.pathname + (url.search || ""));
  if (state.sessionId) writeStore(SESSION_KEY, state.sessionId);
}

function taskLink() {
  return location.origin + location.pathname + (location.search || "");
}

/* ------------------------------ 登录 / 退出 ------------------------------ */

async function enter(value) {
  if ($("loginForm").getAttribute("aria-busy") === "true") return;
  const token = String(value || "").trim();
  if (token.length < 16) {
    showLoginError("访问密钥至少需要 16 个字符。");
    return;
  }
  const version = ++state.enterVersion;
  state.token = token;
  showLoginError("");
  setLoginProgress(window.stupidRemote ? "正在验证访问权限…" : "正在连接…");
  const progress = (event) => {
    if (version === state.enterVersion) setLoginProgress(event.detail === "loading" ? "正在加载工作区…" : "正在建立连接…");
  };
  window.addEventListener("stupid-connection-progress", progress);
  const slow = setTimeout(() => {
    if (version === state.enterVersion) setLoginProgress("连接耗时较长，请稍候…");
  }, 12000);
  let deadline;
  try {
    const [tasks, sessions] = await Promise.race([
      Promise.all([apiTasks(), apiSessions()]),
      new Promise((_, reject) => { deadline = setTimeout(() => {
        const error = new Error("连接超时"); error.status = 408; reject(error);
      }, 60000); })
    ]);
    if (version !== state.enterVersion) return;
    try { sessionStorage.setItem(TOKEN_KEY, token); } catch { /* 隐私模式下仅当前内存有效 */ }
    $("loginView").hidden = true;
    $("boardView").hidden = false;
    state.tasks = Array.isArray(tasks) ? tasks : [];
    state.sessions = Array.isArray(sessions) ? sessions : [];
    const params = new URL(location.href).searchParams;
    const wanted = params.get("task");
    const wantedSession = params.get("session");
    const taskOwner = wanted ? state.tasks.find((task) => task.id === wanted) : null;
    state.selectedId = taskOwner ? wanted : null;
    const knownSessions = new Set(state.sessions.map((session) => session.id));
    const stored = readStore(SESSION_KEY);
    state.sessionId = [wantedSession, taskOwner && taskOwner.sessionId, stored]
      .find((id) => id && knownSessions.has(id)) || (state.sessions[0] ? state.sessions[0].id : null);
    if (!state.selectedId && state.sessionId) {
      const messages = sessionMessages(state.sessionId);
      state.selectedId = messages.length ? messages[messages.length - 1].taskId : null;
    }
    state.task = null;
    state.artifactPath = null;
    state.filePath = null;
    if (!state.sessionId) {
      try {
        const created = await apiCreateSession();
        state.sessionId = created.id;
        state.sessions = await apiSessions();
      } catch { /* 建会话失败时允许用户在界面上重试 */ }
    }
    updateTaskUrl();
    renderAll();
    connectEvents();
    void loadModelCatalog(version);
    void request("/api/system?desktop=1").then((response) => response.json()).then(({ enabled, control }) => {
      if (version === state.enterVersion) {
        setDesktopAvailability(enabled === true, "当前实例未配置");
        $("desktopControlBtn").hidden = enabled !== true || control !== true;
        document.querySelectorAll("[data-desktop-maintenance]").forEach((button) => {
          button.hidden = enabled !== true || control !== true;
        });
      }
    }).catch((error) => {
      if (version === state.enterVersion) {
        setDesktopAvailability(false, error.status === 404 ? "当前实例未配置" : "暂时无法检测");
      }
    });
    startTick();
    await refresh({ list: false, detail: Boolean(state.selectedId) });
    focusComposer(false);
    announce("已连接任务台");
  } catch (error) {
    if (version !== state.enterVersion) return;
    state.token = "";
    window.stupidRemote?.close();
    showLoginError(error.status === 401 ? "访问密钥无效，请重新输入。" :
      error.status === 408 ? "连接超时，请稍后重试。" : "暂时无法连接，请检查网络或稍后重试。");
  } finally {
    clearTimeout(slow);
    clearTimeout(deadline);
    window.removeEventListener("stupid-connection-progress", progress);
    if (version === state.enterVersion) setLoginProgress("");
  }
}

function disconnect(message) {
  state.enterVersion += 1;
  modelCatalog = undefined;
  if ($("modelSettings").matches(":popover-open")) $("modelSettings").hidePopover();
  $("composerSettings").hidden = true;
  draftFiles = [];
  renderDraftFiles();
  const socket = state.socket;
  state.socket = null;
  if (socket) { try { socket.close(); } catch { /* 已关闭 */ } }
  clearTimeout(state.heartbeat);
  clearTimeout(state.reconnect);
  clearTimeout(state.refreshTimer);
  state.refreshTimer = null;
  state.refreshVersion += 1;
  stopTick();
  if (state.viewerOpen) closeViewer();
  releaseDesktopControl();
  $("desktopPreview").close();
  resetDesktopPreview();
  $("desktopControlBtn").hidden = true;
  document.querySelectorAll("[data-desktop-maintenance]").forEach((button) => { button.hidden = true; });
  setDesktopAvailability(false, "正在检查");
  $("desktopCardNote").textContent = "正在检查此实例的桌面预览能力。";
  state.token = "";
  state.sessions = [];
  state.tasks = [];
  state.artifactFiles = [];
  state.task = null;
  state.selectedId = null;
  state.sessionId = null;
  state.artifactPath = null;
  state.filePath = null;
  state.taskListOpen = false;
  try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
  $("boardView").hidden = true;
  $("loginView").hidden = false;
  $("loginSubmit").disabled = false;
  $("tokenInput").value = "";
  $("sessionPanel").hidden = true;
  $("sessionSwitcherBtn").setAttribute("aria-expanded", "false");
  hideOverlays();
  setConnection("未连接", false);
  renderAll();
  $("tokenInput").focus();
  if (message) showLoginError(message);
}

/* ------------------------------ 数据刷新 ------------------------------ */

async function refresh(options) {
  const opts = options || {};
  if (!state.token) return;
  const version = ++state.refreshVersion;
  const id = state.selectedId;
  try {
    const sessionsPromise = opts.list === false ? Promise.resolve(null) : apiSessions();
    const taskPromise = opts.detail === false || !id ? Promise.resolve(null) : apiTask(id);
    const [sessions, task, artifacts] = await Promise.all([sessionsPromise, taskPromise, request("/api/artifacts").then((response) => response.json())]);
    if (version !== state.refreshVersion) return;
    state.artifactFiles = artifacts;
    if (sessions) {
      state.sessions = sessions;
      state.tasks = sessions.flatMap((session) => session.messages.map((message) => ({
        id: message.taskId,
        title: message.text.trim().slice(0, 90),
        text: message.text,
        status: message.status,
        createdAt: message.createdAt,
        source: session.source,
        sessionId: session.id
      }))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (state.sessionId && !sessions.some((session) => session.id === state.sessionId)) {
        state.sessionId = sessions[0] ? sessions[0].id : null;
        state.task = null;
        state.selectedId = null;
        state.artifactPath = null;
        state.filePath = null;
      }
      const messages = state.sessionId ? sessionMessages(state.sessionId) : [];
      if (state.selectedId && !messages.some((message) => message.taskId === state.selectedId)) {
        state.task = null;
        state.selectedId = messages.length ? messages[messages.length - 1].taskId : null;
        state.artifactPath = null;
        state.filePath = null;
      }
      if (!state.selectedId && messages.length) {
        state.selectedId = messages[messages.length - 1].taskId;
        updateTaskUrl();
        void refresh();
        return;
      }
      updateTaskUrl();
    }
    if (task) applyTask(task);
    else if (opts.detail !== false && !state.selectedId) state.task = null;
    renderAll();
  } catch (error) {
    if (version !== state.refreshVersion) return;
    if (error.status === 401) { disconnect("访问密钥无效，请重新连接。"); return; }
    showToast(error.message, "error");
  }
}

function sessionMessages(sessionId) {
  const session = state.sessions.find((item) => item.id === sessionId);
  return session && Array.isArray(session.messages) ? session.messages : [];
}

function currentSession() {
  return state.sessions.find((item) => item.id === state.sessionId) || null;
}

/**
 * 会话概要只带回复和工具数量，逐次工具事件要单独取。
 * 有缓存就用完整任务，没有就先按概要渲染。
 */
function messageView(message) {
  const detail = state.details.get(message.taskId);
  if (detail && detail.status === message.status) {
    return { ...detail, detailLoaded: true, steering: message.steering };
  }
  return {
    id: message.taskId,
    text: message.text,
    status: message.status,
    createdAt: message.createdAt,
    events: [],
    result: message.result || "",
    error: message.error || "",
    plan: message.plan || "",
    attachments: message.attachments,
    steering: message.steering,
    toolCount: message.toolCount || 0,
    tools: Array.isArray(message.tools) ? message.tools : [],
    detailLoaded: false
  };
}

function trimDetails() {
  while (state.details.size > 60) {
    const oldest = state.details.keys().next().value;
    if (oldest === undefined || (state.task && state.task.id === oldest)) break;
    state.details.delete(oldest);
  }
}

async function loadMessageDetail(taskId) {
  if (!state.token || state.details.has(taskId)) return;
  try {
    const task = await apiTask(taskId);
    state.details.set(taskId, task);
    trimDetails();
    // 用户点「展开」就是为了看这一次的参数与结果，加载完成后直接展开
    for (const call of toolCalls(task)) state.expandedCalls.add(callKey(taskId, call));
    renderStream();
  } catch (error) {
    if (error.status === 401) { disconnect("访问密钥无效，请重新连接。"); return; }
    showToast(error.message, "error");
  }
}

function applyTask(task) {
  const previous = state.task;
  const changed = !previous || previous.id !== task.id;
  state.task = task;
  state.selectedId = task.id;
  state.details.set(task.id, task);
  trimDetails();
  if (task.sessionId) state.sessionId = task.sessionId;
  if (changed) {
    state.expandedLogs.clear();
  }
  if (state.lastAnnounced && state.lastAnnounced.taskId === task.id && state.lastAnnounced.status !== task.status) {
    announce("任务状态更新：" + statusLabel(task.status));
  }
  state.lastAnnounced = { taskId: task.id, status: task.status };
  if (state.selectedId) updateTaskUrl();
}

function selectSession(id) {
  if (!id || id === state.sessionId) { closeTaskList(); return; }
  state.sessionId = id;
  if (state.artifactScope === "message") state.artifactScope = "session";
  state.artifactTaskId = null;
  const messages = sessionMessages(id);
  state.selectedId = messages.length ? messages[messages.length - 1].taskId : null;
  state.task = null;
  state.artifactPath = null;
  state.filePath = null;
  state.expandedCalls.clear();
  state.animatedTurns.clear();
  state.animatedCalls.clear();
  updateTaskUrl();
  closeTaskList();
  renderAll();
  void refresh({ list: false, detail: Boolean(state.selectedId) });
  if (state.layout === "compact") setPane("chat");
}

function selectTask(id) {
  if (!id) return;
  const owner = state.tasks.find((item) => item.id === id);
  if (owner && owner.sessionId) state.sessionId = owner.sessionId;
  state.selectedId = id;
  state.task = null;
  state.artifactPath = null;
  state.filePath = null;
  updateTaskUrl();
  renderAll();
  void refresh({ list: false, detail: true });
}

async function createSession() {
  if (!state.token) return;
  try {
    const created = await apiCreateSession();
    state.sessions = await apiSessions();
    state.sessionId = created.id;
    if (state.artifactScope === "message") state.artifactScope = "session";
    state.artifactTaskId = null;
    state.selectedId = null;
    state.task = null;
    state.artifactPath = null;
    state.filePath = null;
    state.expandedCalls.clear();
    state.animatedTurns.clear();
    state.animatedCalls.clear();
    closeTaskList();
    updateTaskUrl();
    renderAll();
    if (state.layout === "compact") setPane("chat");
    focusComposer(false);
    showToast("已新建会话");
    announce("已新建会话，可以开始新的对话");
  } catch (error) {
    if (error.status === 401) disconnect("访问密钥无效，请重新连接。");
    else showToast(error.message, "error");
  }
}

function focusComposer(select) {
  if (state.layout === "compact") setPane("chat");
  const input = $("promptInput");
  input.focus();
  if (select) input.select();
}

/* ------------------------------ 实时连接 ------------------------------ */

function connectEvents() {
  if (window.stupidRemote) {
    if (state.socket) state.socket.close();
    state.socket = window.stupidRemote.events(state.token, () => {
      if (!state.refreshTimer) state.refreshTimer = setTimeout(() => {
        state.refreshTimer = null;
        void refresh();
      }, 150);
    }, (online) => {
      setConnection(online ? "WebRTC · " + window.stupidRemote.route : "远程断开，正在重连", online);
    });
    return;
  }

  clearTimeout(state.reconnect);
  clearTimeout(state.heartbeat);
  setConnection("正在连接实时进度", "connecting");
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  let connection;
  try {
    connection = new WebSocket(protocol + "//" + location.host + "/events");
  } catch (error) {
    setConnection("连接中断，正在重连", false);
    state.reconnect = setTimeout(connectEvents, 1500);
    return;
  }
  state.socket = connection;

  function resetHeartbeat() {
    clearTimeout(state.heartbeat);
    state.heartbeat = setTimeout(() => connection.close(), 35_000);
  }
  resetHeartbeat();

  connection.onopen = () => { if (state.socket === connection) connection.send(state.token); };
  connection.onmessage = (event) => {
    if (state.socket !== connection) return;
    resetHeartbeat();
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === "ready") {
      setConnection("实时连接", true);
      void refresh();
    } else if (data.type === "changed" && !state.refreshTimer) {
      state.refreshTimer = setTimeout(() => {
        state.refreshTimer = null;
        void refresh();
      }, 150);
    }
  };
  connection.onerror = () => { /* onclose 统一处理 */ };
  connection.onclose = (event) => {
    if (state.socket !== connection) return;
    clearTimeout(state.heartbeat);
    if (event.code === 4001) {
      disconnect("访问密钥无效，请重新连接。");
      return;
    }
    setConnection("连接中断，正在重连", false);
    state.reconnect = setTimeout(connectEvents, 1500);
  };
}

/* ------------------------------ 计时器 ------------------------------ */

function startTick() {
  stopTick();
  state.tickTimer = setInterval(tickElapsed, 1000);
}

function stopTick() {
  clearInterval(state.tickTimer);
  state.tickTimer = null;
}

function tickElapsed() {
  if (!state.task) return;
  const screenElapsed = $("screenElapsed");
  if (screenElapsed) screenElapsed.textContent = elapsedText(state.task);
  const liveText = $("streamLiveText");
  if (liveText && isActive(state.task.status)) {
    liveText.textContent = "Agent 正在执行 · " + elapsedText(state.task);
  }
}

/* ------------------------------ 任务数据派生 ------------------------------ */

function taskEvents(task) {
  return (task && Array.isArray(task.events)) ? task.events : [];
}

function planText(task) {
  for (const event of taskEvents(task)) {
    if (event.detail && event.detail.type === "plan" && event.detail.text) return event.detail.text;
  }
  return "";
}

function toolCalls(task) {
  const calls = new Map();
  for (const event of taskEvents(task)) {
    const detail = event.detail || {};
    if (detail.type === "tool_started") {
      calls.set(detail.callId, {
        callId: detail.callId, tool: detail.tool, startedAt: event.at,
        finishedAt: null, isError: false, args: detail.args || "", result: "", truncated: false
      });
    } else if (detail.type === "tool_finished") {
      const call = calls.get(detail.callId) || {
        callId: detail.callId, tool: detail.tool, startedAt: event.at,
        finishedAt: null, isError: false, args: "", result: "", truncated: false
      };
      call.finishedAt = event.at;
      call.isError = Boolean(detail.isError);
      if (detail.result) call.result = detail.result;
      call.truncated = Boolean(detail.truncated);
      calls.set(detail.callId, call);
    }
  }
  return [...calls.values()];
}

function currentTool(task) {
  const calls = toolCalls(task);
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    if (!calls[index].finishedAt) return calls[index];
  }
  return null;
}

function toolSummary(task) {
  const summary = new Map();
  for (const call of toolCalls(task)) {
    const record = summary.get(call.tool) || { tool: call.tool, count: 0, errors: 0, running: false };
    record.count += 1;
    if (call.isError) record.errors += 1;
    if (!call.finishedAt) record.running = true;
    summary.set(call.tool, record);
  }
  return [...summary.values()].sort((a, b) => b.count - a.count);
}

function taskElapsedMs(task) {
  if (!task) return 0;
  const start = new Date(task.createdAt).getTime();
  const last = taskEvents(task).at(-1);
  const end = isActive(task.status) ? Date.now() : new Date((last && last.at) || task.createdAt).getTime();
  return Math.max(0, end - start);
}

function elapsedText(task) {
  if (!task) return "—";
  const text = formatDuration(taskElapsedMs(task));
  return task.status === "queued" ? "等待 " + text : text;
}

/* ------------------------------ 制品 / 文件预览数据 ------------------------------ */

function isRenderableFile(file) {
  return Boolean(file) && (MARKDOWN_EXT.test(file.path) || HTML_EXT.test(file.path) || SVG_EXT.test(file.path));
}

function previewMode(kind, file) {
  if (!isRenderableFile(file)) return "source";
  return state.previewModes[kind] === "source" ? "source" : "rendered";
}

function fileCacheKey(taskId, path) {
  return taskId + ":" + path;
}

function newCacheRecord() {
  return { blob: null, text: null, url: null, html: null, error: "", pending: new Set() };
}

function trimFileCache() {
  while (state.fileCache.size > 40) {
    const entry = state.fileCache.entries().next().value;
    if (!entry) break;
    const [key, record] = entry;
    if (record.url) URL.revokeObjectURL(record.url);
    state.fileCache.delete(key);
  }
}

function previewData(kind, file, need) {
  if (!file) return { record: null, data: null };
  const record = state.fileCache.get(fileCacheKey(file.taskId, file.path)) || null;
  const data = record
    ? (need === "image" || need === "audio")
      ? record.url
      : need === "html"
        ? record.html
        : need === "text"
          ? (record.text == null ? null : record.text)
          : null
    : null;
  return { record, data };
}

function previewSizeError(file, need) {
  const limit = { image: MEDIA_PREVIEW_MAX, audio: MEDIA_PREVIEW_MAX, html: HTML_PREVIEW_MAX }[need] ?? TEXT_PREVIEW_MAX;
  return file.size > limit
    ? "文件较大（" + formatSize(file.size) + "），超过 " + formatSize(limit) + " 预览上限，请下载后查看。"
    : "";
}

async function loadPreviewData(kind, file, need) {
  if (!file || need === "none") return;
  const taskId = file.taskId;
  const key = fileCacheKey(taskId, file.path);
  let record = state.fileCache.get(key);
  if (!record) {
    record = newCacheRecord();
    state.fileCache.set(key, record);
    trimFileCache();
  }
  if (record.pending.has(need)) return;
  record.pending.add(need);
  try {
    const sizeError = previewSizeError(file, need);
    if (sizeError) throw new Error(sizeError);
    record.error = "";
    if (!record.blob) {
      const response = await request("/api/tasks/" + encodeURIComponent(taskId) + "/file?path=" + encodeURIComponent(file.path));
      record.blob = await response.blob();
    }
    if ((need === "image" || need === "audio") && !record.url) record.url = URL.createObjectURL(record.blob);
    if ((need === "text" || need === "html") && record.text == null) record.text = await record.blob.text();
    if (need === "html" && !record.html) record.html = await buildHtmlPreview(record.text, file);
  } catch (error) {
    record.error = error.message;
  } finally {
    record.pending.delete(need);
    if (filesForScope().some((item) => fileKey(item) === fileKey(file))) {
      renderPreviewArea("artifact");
      renderPreviewArea("file");
      if (state.viewerOpen) renderViewer();
    }
  }
}

function resolveArtifactPath(baseDir, raw) {
  try {
    const base = "https://artifact.local/" + (baseDir === "./" ? "" : baseDir);
    const url = new URL(raw, base);
    const path = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const parts = path.split("/");
    if (!path || parts.some((part) => !part || part === "." || part === "..")) return null;
    return path;
  } catch {
    return null;
  }
}

async function loadArtifactBlob(taskId, path) {
  const key = fileCacheKey(taskId, path);
  let record = state.fileCache.get(key);
  if (!record) {
    record = newCacheRecord();
    state.fileCache.set(key, record);
    trimFileCache();
  }
  if (!record.blob) {
    const response = await request("/api/tasks/" + encodeURIComponent(taskId) + "/file?path=" + encodeURIComponent(path));
    record.blob = await response.blob();
  }
  return record;
}

async function buildHtmlPreview(htmlText, file) {
  const taskId = file.taskId;
  const documentNode = new DOMParser().parseFromString(htmlText, "text/html");
  documentNode.querySelectorAll("script, iframe, object, embed, form").forEach((node) => node.remove());
  const siblings = state.artifactFiles.filter((item) => item.taskId === taskId);
  const known = new Set(siblings.map((item) => item.path));
  const sizes = new Map(siblings.map((item) => [item.path, item.size]));
  const baseDir = fileFolder(file.path);
  let missing = 0;
  let external = 0;
  let budget = 40 * 1024 * 1024;
  const assets = [...documentNode.querySelectorAll("img[src], source[src], video[poster]")].slice(0, 40);
  await Promise.all(assets.map(async (node) => {
    const attribute = node.hasAttribute("poster") ? "poster" : "src";
    const raw = node.getAttribute(attribute);
    if (!raw) return;
    if (/^(https?:|\/\/)/i.test(raw)) {
      external += 1;
      node.removeAttribute(attribute);
      return;
    }
    if (/^(data:|blob:|#)/i.test(raw)) return;
    const resolved = resolveArtifactPath(baseDir, raw);
    if (!resolved || !known.has(resolved) || (sizes.get(resolved) || 0) > MEDIA_PREVIEW_MAX || (sizes.get(resolved) || 0) > budget) {
      missing += 1;
      node.removeAttribute(attribute);
      return;
    }
    budget -= sizes.get(resolved) || 0;
    try {
      const record = await loadArtifactBlob(taskId, resolved);
      if (!record.url) record.url = URL.createObjectURL(record.blob);
      node.setAttribute(attribute, record.url);
    } catch {
      missing += 1;
      node.removeAttribute(attribute);
    }
  }));
  const styles = [...documentNode.querySelectorAll('link[rel="stylesheet"][href]')].slice(0, 12);
  await Promise.all(styles.map(async (node) => {
    const raw = node.getAttribute("href");
    if (!raw) return;
    if (/^(https?:|\/\/|data:)/i.test(raw)) {
      external += 1;
      node.remove();
      return;
    }
    const resolved = resolveArtifactPath(baseDir, raw);
    if (!resolved || !known.has(resolved)) {
      node.remove();
      return;
    }
    try {
      const record = await loadArtifactBlob(taskId, resolved);
      if (record.text == null) record.text = await record.blob.text();
      node.setAttribute("href", URL.createObjectURL(new Blob([record.text], { type: "text/css" })));
    } catch {
      node.remove();
    }
  }));
  if (missing > 0 || external > 0) {
    const parts = [];
    if (missing > 0) parts.push(missing + " 个本地资源未加载");
    if (external > 0) parts.push(external + " 个外部资源已忽略");
    announce("HTML 渲染预览：" + parts.join("，"));
  }
  return "<!doctype html>\n" + documentNode.documentElement.outerHTML;
}

/* ------------------------------ 下载 / 复制 ------------------------------ */

async function downloadFile(file) {
  if (!file) return;
  const path = file.path;
  try {
    const response = await request(
      "/api/tasks/" + encodeURIComponent(file.taskId) + "/file?path=" + encodeURIComponent(path)
    );
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = path.split("/").pop() || "artifact";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    showToast("已开始下载 " + link.download);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch { /* 忽略 */ }
    area.remove();
  }
  showToast(message);
}

/* ------------------------------ 渲染：总览 ------------------------------ */

function renderAll() {
  renderHeader();
  renderSessionList();
  renderRoadmap();
  renderStream();
  renderScreen();
  renderArtifacts();
  renderFiles();
  renderLog();
  renderStatusbar();
  renderComposerState();
  if (state.viewerOpen) renderViewer();
  updateWorkspaceTitle();
}

function renderHeader() {
  const task = state.task;
  const session = currentSession();
  const running = state.tasks.filter((item) => isActive(item.status)).length;
  // 徽标跟着当前会话走，表示这一段对话里有几条消息
  $("sessionCount").textContent = String(session ? session.taskCount : state.sessions.length);
  $("runCount").textContent = running + " 个运行中";
  $("runCount").dataset.active = String(running > 0);
  $("sessionSwitcherTitle").textContent = session ? truncate(session.title, 24) : "新建会话";
  $("sessionTitle").textContent = session
    ? truncate(session.title, 42)
    : (task ? truncate(firstLine(task.text), 42) : "尚未选择会话");
  const files = filesForScope().length;
  ["segCountArtifacts", "segCountFiles"].forEach((id) => {
    const node = $(id);
    node.textContent = String(files);
    node.hidden = files === 0;
  });
  ["navBadgeArtifacts", "navBadgeFiles"].forEach((id) => {
    const node = $(id);
    node.textContent = String(files);
    node.hidden = files === 0;
  });
}

/* ------------------------------ 渲染：会话列表 ------------------------------ */

function renderSessionList() {
  const list = $("sessionList");
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  const previousNote = $("sessionPanel").querySelector(".session-note");
  if (previousNote) previousNote.remove();
  const fragment = document.createDocumentFragment();
  for (const session of state.sessions) {
    const item = make("li");
    const button = make("button", "session-row");
    button.type = "button";
    button.dataset.id = session.id;
    if (session.id === state.sessionId) button.setAttribute("aria-current", "true");
    const dot = make("span", "status-dot");
    dot.dataset.status = session.running ? "running" : latestStatus(session);
    const body = make("span", "task-body");
    body.appendChild(make("span", "task-title", session.title || "未命名会话"));
    const meta = make("span", "task-meta");
    meta.textContent = session.taskCount + " 条消息 · " + formatDateTime(session.updatedAt);
    body.appendChild(meta);
    const badge = make("span", "session-badge", session.source === "im" ? "IM" : "网页");
    badge.dataset.source = session.source;
    button.append(dot, body, badge);
    button.addEventListener("click", () => selectSession(session.id));
    item.appendChild(button);
    fragment.appendChild(item);
  }
  list.replaceChildren(fragment);
  $("sessionListEmpty").hidden = state.sessions.length > 0;
  const hint = make("p", "session-note", "新建会话后，同一条消息链路会保留上下文；IM 会话按聊天自动归类。");
  $("sessionPanel").appendChild(hint);
  if (focused) {
    const restored = list.querySelector('[data-id="' + focused + '"]');
    if (restored) restored.focus({ preventScroll: true });
  }
}

function latestStatus(session) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  return messages.length ? messages[messages.length - 1].status : "cancelled";
}

function openTaskList() {
  state.taskListOpen = true;
  renderSessionList();
  $("sessionPanel").hidden = false;
  $("sessionSwitcherBtn").setAttribute("aria-expanded", "true");
}

function closeTaskList() {
  state.taskListOpen = false;
  $("sessionPanel").hidden = true;
  $("sessionSwitcherBtn").setAttribute("aria-expanded", "false");
}

function toggleTaskList() {
  if (state.taskListOpen) closeTaskList();
  else {
    openTaskList();
  }
}

/* ------------------------------ 渲染：路线图 ------------------------------ */

function renderRoadmap() {
  const task = state.task;
  const list = $("roadmapList");
  if (!task) {
    list.replaceChildren();
    $("planBadge").textContent = "等待执行";
    $("planBadge").dataset.state = "idle";
    $("planBar").style.width = "0%";
    return;
  }
  const plan = planText(task);
  const calls = toolCalls(task);
  const files = task.files || [];
  const runningTool = currentTool(task);

  const steps = [];
  steps.push({
    title: "接收任务并排队",
    state: task.status === "queued" ? "active" : "done",
    meta: task.status === "queued" ? "等待执行" : "已开始"
  });
  steps.push({
    title: plan ? truncate(plan, 60) : "生成执行计划",
    state: plan ? "done" : (isActive(task.status) ? "active" : "pending"),
    meta: plan ? "已生成" : (isActive(task.status) ? "进行中" : "")
  });
  steps.push({
    title: calls.length ? "执行工具 · " + calls.length + " 次" : "执行工具",
    state: calls.length === 0
      ? (isActive(task.status) ? "active" : "pending")
      : runningTool ? "active" : "done",
    meta: calls.length ? calls.length + " 次调用" : ""
  });
  steps.push({
    title: "整理并返回结果",
    state: task.result ? "done" : (task.status === "running" ? "active" : "pending"),
    meta: task.result ? "已完成" : ""
  });
  steps.push({
    title: "交付制品",
    state: files.length > 0 ? "done" : (task.status === "completed" ? "done" : "pending"),
    meta: files.length > 0 ? files.length + " 个文件" : ""
  });

  if (task.status === "failed" || task.status === "cancelled") {
    const errors = calls.some((call) => call.isError);
    const index = errors ? 2 : 3;
    steps[index].state = "failed";
    steps[index].meta = task.status === "cancelled" ? "已取消" : "失败";
    for (let cursor = index + 1; cursor < steps.length; cursor += 1) {
      if (steps[cursor].state !== "done") steps[cursor].state = "pending";
    }
  }

  const stopped = task.status === "failed" || task.status === "cancelled";
  const doneSteps = steps.filter((step) => step.state === "done").length;
  $("planBar").style.width = Math.round((doneSteps / steps.length) * 100) + "%";
  $("planBar").dataset.state = task.status;
  $("planBadge").textContent = stopped
    ? "已中止"
    : task.status === "queued"
      ? "排队中"
      : task.status === "completed"
        ? "已完成"
        : doneSteps + "/" + steps.length + " 步";

  const fragment = document.createDocumentFragment();
  for (const step of steps) {
    const item = make("li", "roadmap-step");
    item.dataset.state = step.state;
    const marker = make("span", "step-marker");
    if (step.state === "done") marker.appendChild(iconEl("check"));
    else if (step.state === "active") {
      const icon = iconEl("loader");
      icon.classList.add("spinning");
      marker.appendChild(icon);
    } else if (step.state === "failed") marker.appendChild(iconEl("x"));
    item.appendChild(marker);
    item.appendChild(make("span", "step-title", step.title));
    if (step.meta) item.appendChild(make("span", "step-meta", step.meta));
    fragment.appendChild(item);
  }
  list.replaceChildren(fragment);
}

/* ------------------------------ 渲染：对话流 ------------------------------ */

function toolIconName(tool) {
  const name = String(tool || "").toLowerCase();
  if (name.includes("bash") || name.includes("shell") || name.includes("terminal")) return "terminal";
  if (name.includes("read") || name.includes("write") || name.includes("edit") || name.includes("file")) return "file";
  if (name.includes("web") || name.includes("search") || name.includes("weather")) return "sparkles";
  if (name.includes("cron") || name.includes("profile") || name.includes("memory")) return "clock";
  return "zap";
}

function streamIsAtBottom(node) {
  return node.scrollHeight - node.scrollTop - node.clientHeight < 60;
}

function callKey(taskId, call) {
  return taskId + ":" + call.callId;
}

function toolDetailRows(call) {
  const rows = [];
  rows.push({ label: "参数", text: call.args, empty: "（无参数）" });
  if (call.finishedAt) {
    rows.push({ label: call.isError ? "错误信息" : "结果", text: call.result, empty: "（无输出）", warning: call.truncated });
  }
  return rows;
}

function buildToolAction(task, call) {
  const finished = Boolean(call.finishedAt);
  const stoppedTask = task.status === "failed" || task.status === "cancelled";
  const stopped = !finished && stoppedTask;
  const duration = finished
    ? new Date(call.finishedAt).getTime() - new Date(call.startedAt).getTime()
    : 0;
  const key = callKey(task.id, call);
  const open = state.expandedCalls.has(key);

  const action = make("div", "action");
  // 只有第一次出现的卡片才播放入场动画，否则每次刷新整屏都会闪一下
  if (state.animatedCalls.has(key)) action.classList.add("no-anim");
  action.dataset.state = call.isError ? "error" : finished ? "finished" : stopped ? "stopped" : "running";
  action.dataset.open = String(open);
  const expandable = Boolean(call.args) || Boolean(call.result) || finished;
  action.dataset.expandable = String(expandable);

  const toggle = make("button", "action-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", (open ? "收起" : "查看") + " " + (call.tool || "工具") + " 详情");

  const icon = make("span", "action-icon");
  if (call.isError) icon.appendChild(iconEl("alert"));
  else if (finished) icon.appendChild(iconEl("check"));
  else if (stopped) icon.appendChild(iconEl("square"));
  else {
    const loader = iconEl("loader");
    loader.classList.add("spinning");
    icon.appendChild(loader);
  }
  const body = make("span", "action-body");
  body.appendChild(make("span", "action-name", call.tool || "工具"));
  body.appendChild(make(
    "span", "action-note",
    call.isError
      ? "执行失败"
      : finished
        ? "已完成 · " + formatDuration(duration)
        : stopped
          ? (task.status === "cancelled" ? "已取消" : "已中止")
          : "执行中…"
  ));
  toggle.append(icon, body);
  toggle.appendChild(make("span", "action-time", formatClock(call.startedAt)));
  if (expandable) toggle.appendChild(iconEl("chevron-down", "icon action-chevron"));
  action.appendChild(toggle);
  if (!finished && task.status === "running") {
    const stop = make("button", "chip", "中止工具并继续");
    stop.type = "button";
    stop.addEventListener("click", async () => {
      stop.disabled = true;
      try {
        await request("/api/tasks/" + encodeURIComponent(task.id) + "/interrupt-tool?callId=" + encodeURIComponent(call.callId), { method: "POST" });
        showToast("已请求中止工具，Agent 将继续执行");
        await refresh();
      } catch (error) {
        showToast(error.message, "error");
        stop.disabled = false;
      }
    });
    action.appendChild(stop);
  }

  if (expandable && open) {
    const detail = make("div", "action-detail");
    for (const row of toolDetailRows(call)) {
      detail.appendChild(make("div", "detail-label", row.label));
      if (row.text) {
        const pre = make("pre");
        pre.textContent = row.text;
        detail.appendChild(pre);
      } else {
        detail.appendChild(make("div", "detail-empty", row.empty));
      }
      if (row.warning) detail.appendChild(make("div", "detail-warning", "内容较长，已截断显示"));
    }
    action.appendChild(detail);
  }

  if (expandable) {
    toggle.addEventListener("click", () => {
      if (state.expandedCalls.has(key)) state.expandedCalls.delete(key);
      else state.expandedCalls.add(key);
      const previous = state.expandedCalls.has(key);
      toggle.setAttribute("aria-expanded", String(previous));
      toggle.setAttribute("aria-label", (previous ? "收起" : "查看") + " " + (call.tool || "工具") + " 详情");
      const scroll = $("stream").scrollTop;
      renderStream();
      $("stream").scrollTop = scroll;
    });
  }

  return action;
}

function appendTurn(fragment, task, viewState) {
  const running = task.status === "queued" || task.status === "running" || task.status === "cancelling";
  const turnKey = task.id + ":" + task.status;
  const animate = !state.animatedTurns.has(turnKey);
  const userBubble = make("div", "msg msg-user");
  if (!animate) userBubble.classList.add("no-anim");
  const userHead = make("div", "msg-head");
  userHead.appendChild(make("span", "who", "我"));
  userHead.appendChild(make("span", "spacer"));
  if (viewState.multiple) userHead.appendChild(make("span", "turn-index", "#" + viewState.index));
  userHead.appendChild(make("span", null, formatClock(task.createdAt)));
  userBubble.appendChild(userHead);
  userBubble.appendChild(make("div", "msg-text", task.text));
  if (task.attachments?.length) {
    const attachments = make("div", "attachment-list");
    for (const file of task.attachments) {
      const chip = make("span", "attachment-chip");
      chip.title = file.markdownPath ? file.path + "\n" + file.markdownPath : file.path;
      chip.appendChild(make("span", null, file.name));
      attachments.appendChild(chip);
    }
    userBubble.appendChild(attachments);
  }
  if (running) {
    const pill = make("span", "msg-status");
    const icon = iconEl("loader");
    icon.classList.add("spinning");
    pill.append(icon, make("span", null, statusLabel(task.status)));
    userBubble.appendChild(pill);
  }
  fragment.appendChild(userBubble);

  const plan = task.detailLoaded ? planText(task) : task.plan;
  if (plan) {
    const planBubble = make("div", "msg msg-plan");
    if (!animate) planBubble.classList.add("no-anim");
    const head = make("div", "msg-head");
    head.appendChild(iconEl("sparkles", "icon"));
    head.appendChild(make("span", "who", "Agent · 计划"));
    head.appendChild(make("span", "spacer"));
    head.appendChild(make("span", null, viewState.multiple ? formatClock(task.createdAt) : "任务开始"));
    planBubble.appendChild(head);
    const body = make("div", "msg-text");
    body.appendChild(renderMarkdown(plan));
    planBubble.appendChild(body);
    fragment.appendChild(planBubble);
  }

  const calls = task.detailLoaded ? toolCalls(task) : [];
  if (calls.length) {
    const group = make("div", "actions");
    for (const call of calls) group.appendChild(buildToolAction(task, call));
    fragment.appendChild(group);
  } else if (!task.detailLoaded && task.toolCount > 0) {
    const group = make("div", "actions");
    const toggle = make("button", "action action-load");
    toggle.type = "button";
    toggle.dataset.state = "idle";
    const icon = make("span", "action-icon");
    icon.appendChild(iconEl("terminal"));
    const body = make("span", "action-body");
    body.appendChild(make("span", "action-name", task.toolCount + " 次工具调用"));
    const names = (task.tools || []).join(" · ");
    body.appendChild(make("span", "action-note", names ? names + " · 点击展开参数与结果" : "点击展开参数与结果"));
    toggle.append(icon, body);
    toggle.appendChild(iconEl("chevron-down", "icon action-chevron"));
    toggle.addEventListener("click", () => {
      toggle.disabled = true;
      toggle.dataset.state = "loading";
      body.querySelector(".action-note").textContent = "正在读取…";
      void loadMessageDetail(task.id);
    });
    group.appendChild(toggle);
    fragment.appendChild(group);
  }

  for (const message of task.steering || []) {
    const bubble = make("div", "msg msg-user no-anim");
    const head = make("div", "msg-head");
    head.appendChild(make("span", "who", "我 · 追加指令"));
    head.appendChild(make("span", "spacer"));
    head.appendChild(make("span", null, message.delivered ? "已送达" : running ? "等待送达" : "未送达"));
    bubble.append(head, make("div", "msg-text", message.text));
    fragment.appendChild(bubble);
  }

  if (task.result) {
    const resultBubble = make("div", "msg");
    if (!animate) resultBubble.classList.add("no-anim");
    const head = make("div", "msg-head");
    head.appendChild(iconEl("check-circle", "icon"));
    head.appendChild(make("span", "who", "Agent · 结果"));
    head.appendChild(make("span", "spacer"));
    const events = taskEvents(task);
    head.appendChild(make("span", null, formatClock(events.length ? events[events.length - 1].at : task.createdAt)));
    resultBubble.appendChild(head);
    const body = make("div", "msg-text");
    body.appendChild(renderMarkdown(task.result));
    resultBubble.appendChild(body);
    const filesButton = make("button", "chip", "查看本轮文件");
    filesButton.type = "button";
    filesButton.addEventListener("click", () => { void viewTurnFiles(task.id); });
    resultBubble.appendChild(filesButton);
    fragment.appendChild(resultBubble);
  }

  if (task.error) {
    const errorBubble = make("div", "msg msg-error");
    if (!animate) errorBubble.classList.add("no-anim");
    const head = make("div", "msg-head");
    head.appendChild(iconEl("alert", "icon"));
    head.appendChild(make("span", "who", "执行失败"));
    errorBubble.appendChild(head);
    errorBubble.appendChild(make("div", "msg-text", task.error));
    fragment.appendChild(errorBubble);
  }

  if (!task.result && !task.error) {
    const chip = make("div", "msg-status");
    if (task.status === "queued") {
      chip.appendChild(iconEl("clock"));
      chip.appendChild(make("span", null, "已排队，等待主机执行"));
      const cancel = make("button", "chip", "取消排队");
      cancel.type = "button";
      cancel.addEventListener("click", () => { void cancelTask(task.id, true); });
      chip.appendChild(cancel);
    } else if (task.status === "cancelling") {
      const icon = iconEl("loader");
      icon.classList.add("spinning");
      chip.appendChild(icon);
      chip.appendChild(make("span", null, "正在取消，等待当前操作退出"));
    } else if (task.status === "cancelled") {
      chip.appendChild(iconEl("square"));
      chip.appendChild(make("span", null, "已取消，已产生的文件会保留"));
    } else if (running) {
      const icon = iconEl("loader");
      icon.classList.add("spinning");
      chip.appendChild(icon);
      const text = make("span", null, "Agent 正在执行");
      text.id = "streamLiveText";
      chip.appendChild(text);
    }
    if (chip.childNodes.length) fragment.appendChild(chip);
  }
}

function renderStream() {
  const stream = $("stream");
  const atBottom = streamIsAtBottom(stream);
  const task = state.task;
  const fragment = document.createDocumentFragment();
  const messages = state.sessionId ? sessionMessages(state.sessionId) : [];

  if (!messages.length) {
    const empty = make("div", "stream-empty");
    empty.appendChild(iconEl("sparkles", "icon"));
    empty.appendChild(make("h2", null, "开始一段新对话"));
    empty.appendChild(make("p", null, "在下方输入指令，开始对话。同一会话里的消息会连续执行并保留上下文。"));
    fragment.appendChild(empty);
    stream.replaceChildren(fragment);
    if (atBottom) stream.scrollTop = stream.scrollHeight;
    return;
  }

  messages.forEach((message, index) => {
    appendTurn(fragment, messageView(message), { index: index + 1, multiple: messages.length > 1 });
  });

  stream.replaceChildren(fragment);
  for (const message of messages) {
    state.animatedTurns.add(message.taskId + ":" + message.status);
    const detail = state.details.get(message.taskId);
    if (detail) for (const call of toolCalls(detail)) state.animatedCalls.add(callKey(message.taskId, call));
  }
  if (atBottom || state.streamTaskId !== task?.id) stream.scrollTop = stream.scrollHeight;
  state.streamTaskId = task ? task.id : null;
}

/* ------------------------------ Markdown（安全 DOM 构建） ------------------------------ */

function resolveMarkdownImage(file, raw) {
  if (!file || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) return null;
  // Generated articles may use a task-prefixed path rather than a document-relative path.
  const prefix = file.taskId + "/";
  const rooted = raw.startsWith("artifacts/" + prefix) ? raw.slice(("artifacts/" + prefix).length)
    : raw.startsWith(prefix) ? raw.slice(prefix.length) : null;
  const path = resolveArtifactPath(rooted === null ? fileFolder(file.path) : "./", rooted === null ? raw : rooted);
  return state.artifactFiles.find((item) => item.taskId === file.taskId && item.path === path &&
    (IMAGE_EXT.test(item.path) || SVG_EXT.test(item.path)) && item.size <= MEDIA_PREVIEW_MAX) || null;
}

function hydrateMarkdownImage(image, file) {
  const raw = image.getAttribute("data-markdown-src") || "";
  image.removeAttribute("data-markdown-src");
  image.style.maxWidth = "100%";
  image.style.height = "auto";
  const fallback = () => image.replaceWith(make("span", null, "图片无法加载：" + (image.alt || raw)));
  image.onerror = fallback;
  const asset = resolveMarkdownImage(file, raw);
  if (!asset) { fallback(); return; }
  void loadArtifactBlob(asset.taskId, asset.path).then((record) => {
    if (!record.url) record.url = URL.createObjectURL(record.blob);
    image.src = record.url;
  }).catch(fallback);
}

function highlightCode(code, language) {
  if (!language || !window.hljs?.getLanguage(language)) return;
  code.innerHTML = window.hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value;
}

function renderMarkdown(text, file) {
  const escape = (value) => String(value || "").replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const renderer = new marked.Renderer();
  renderer.image = ({ href, text }) =>
    '<img data-markdown-src="' + escape(href) + '" alt="' + escape(text) + '">';
  renderer.code = ({ text, lang }) => {
    const language = (lang || "").trim().split(/\s+/, 1)[0].toLowerCase();
    return '<pre><code data-code-language="' + escape(language) + '">' + escape(text) + '</code></pre>\n';
  };
  const html = marked.parse(String(text == null ? "" : text), { renderer, gfm: true, breaks: true, async: false });
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
      "blockquote", "pre", "code", "strong", "em", "del", "ul", "ol", "li",
      "table", "thead", "tbody", "tr", "th", "td", "a", "img", "input"],
    ALLOWED_ATTR: ["href", "title", "alt", "data-markdown-src", "data-code-language", "start", "align", "type", "checked", "disabled"],
    ALLOW_DATA_ATTR: false
  });
  fragment.querySelectorAll("pre > code[data-code-language]").forEach((code) => {
    highlightCode(code, code.dataset.codeLanguage);
  });
  fragment.querySelectorAll("a").forEach((link) => {
    const href = link.getAttribute("href") || "";
    if (!/^(https?:|mailto:|#)/i.test(href)) link.removeAttribute("href");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  });
  fragment.querySelectorAll("input").forEach((input) => { input.type = "checkbox"; input.disabled = true; });
  fragment.querySelectorAll("img").forEach((image) => hydrateMarkdownImage(image, file));
  return fragment;
}

/* ------------------------------ 渲染：屏幕（省流遥测） ------------------------------ */

function renderScreen() {
  const task = state.task;
  const stopped = Boolean(task) && (task.status === "failed" || task.status === "cancelled");
  const current = task && !stopped ? currentTool(task) : null;
  const calls = task ? toolCalls(task) : [];
  $("screenStatus").textContent = task ? statusLabel(task.status) : "—";
  $("screenAction").textContent = !task
    ? "—"
    : stopped ? (task.status === "cancelled" ? "已取消" : "执行失败")
      : current ? (current.tool || "工具") + " 执行中"
        : task.status === "completed" ? "已结束"
          : task.status === "running" ? "整理结果" : "等待执行";
  $("screenElapsed").textContent = task ? elapsedText(task) : "—";
  $("screenCounts").textContent = task ? taskEvents(task).length + " / " + calls.length : "—";
  $("screenFeedMeta").textContent = state.connected ? "实时同步" : "未连接";

  const feed = $("screenFeed");
  const events = task ? taskEvents(task).slice(-10) : [];
  const fragment = document.createDocumentFragment();
  for (const event of events) {
    const detail = event.detail || {};
    const line = make("li", "feed-line");
    let icon = "check";
    let tone = "done";
    let text = "";
    if (detail.type === "status") {
      icon = "check-circle";
      text = formatClockSeconds(event.at) + " 状态 → " + statusLabel(detail.status);
      if (detail.status === "failed" || detail.status === "cancelled") { icon = "x-circle"; tone = "error"; }
      else if (detail.status === "cancelling") { icon = "loader"; tone = "active"; }
    } else if (detail.type === "plan") {
      icon = "sparkles";
      text = formatClockSeconds(event.at) + " 计划：" + truncate(detail.text || "", 64);
    } else if (detail.type === "tool_started") {
      icon = "loader";
      tone = "active";
      text = formatClockSeconds(event.at) + " 开始 " + (detail.tool || "工具");
    } else if (detail.type === "tool_finished") {
      icon = detail.isError ? "x-circle" : "check";
      tone = detail.isError ? "error" : "done";
      text = formatClockSeconds(event.at) + " " + (detail.isError ? "失败" : "完成") + " " + (detail.tool || "工具");
    }
    line.dataset.tone = tone;
    line.appendChild(iconEl(icon));
    line.appendChild(make("span", "feed-text", text || "事件"));
    fragment.appendChild(line);
  }
  feed.replaceChildren(fragment);
  $("screenFeedEmpty").hidden = events.length > 0;

  const toolList = $("screenToolList");
  const summary = task ? toolSummary(task) : [];
  const maxCount = summary.reduce((max, item) => Math.max(max, item.count), 1);
  const toolFragment = document.createDocumentFragment();
  for (const item of summary) {
    const line = make("li", "tool-line");
    line.appendChild(iconEl(toolIconName(item.tool), "icon icon-sm"));
    line.appendChild(make("span", "tool-name", item.tool || "工具"));
    const bar = make("span", "mini-bar");
    const fill = make("i");
    fill.style.width = Math.round((item.count / maxCount) * 100) + "%";
    bar.appendChild(fill);
    line.appendChild(bar);
    line.appendChild(make(
      "span", "tool-count",
      item.count + " 次" + (item.errors ? " · " + item.errors + " 失败" : "") + (item.running && !stopped ? " · 执行中" : "")
    ));
    toolFragment.appendChild(line);
  }
  toolList.replaceChildren(toolFragment);
  $("screenToolEmpty").hidden = summary.length > 0;
  $("screenToolMeta").textContent = calls.length + " 次";
}

/* ------------------------------ 渲染：制品 / 文件 ------------------------------ */

function fileKey(file) {
  return fileCacheKey(file.taskId, file.path);
}

function filesForScope() {
  if (state.artifactScope === "all") return state.artifactFiles;
  if (state.artifactScope === "message") return state.artifactFiles.filter((file) => file.taskId === state.artifactTaskId);
  return state.artifactFiles.filter((file) => file.sessionId === state.sessionId);
}

function currentFile(kind) {
  const key = kind === "artifact" ? state.artifactPath : state.filePath;
  return filesForScope().find((file) => fileKey(file) === key) || null;
}

async function viewTurnFiles(taskId) {
  state.artifactScope = "message";
  state.artifactTaskId = taskId;
  state.artifactPath = null;
  state.filePath = null;
  setPane("files");
  await refresh();
}

function renderFileList(kind) {
  const isArtifact = kind === "artifact";
  const list = $(isArtifact ? "artifactList" : "fileTree");
  const empty = $(isArtifact ? "artifactEmpty" : "fileEmpty");
  const meta = $(isArtifact ? "artifactSideMeta" : "fileSideMeta");
  const files = filesForScope();
  const pathKey = isArtifact ? "artifactPath" : "filePath";
  const focusedPath = list.contains(document.activeElement) ? document.activeElement.dataset.path : null;
  if (files.length && !files.some((file) => fileKey(file) === state[pathKey])) state[pathKey] = fileKey(files[0]);
  if (!files.length) state[pathKey] = null;
  meta.textContent = String(files.length);

  const fragment = document.createDocumentFragment();
  const scopeItem = make("li");
  const scope = make("select", "file-item");
  scope.setAttribute("aria-label", "制品范围");
  const scopes = [["session", "当前会话的全部制品"], ["all", "全部会话的制品"]];
  if (state.artifactTaskId) scopes.push(["message", "指定消息的制品"]);
  for (const [value, label] of scopes) {
    const option = make("option", null, label);
    option.value = value;
    option.selected = value === state.artifactScope;
    scope.appendChild(option);
  }
  scope.addEventListener("change", () => {
    state.artifactScope = scope.value;
    state.artifactPath = null;
    state.filePath = null;
    renderAll();
  });
  scopeItem.appendChild(scope);
  fragment.appendChild(scopeItem);
  for (const file of files) {
    const item = make("li");
    const button = make("button", "file-item");
    button.type = "button";
    button.dataset.path = fileKey(file);
    if (fileKey(file) === state[pathKey]) button.setAttribute("aria-current", "true");
    const badge = make("span", "file-type", fileExt(file.path));
    const metaWrap = make("span", "file-meta");
    metaWrap.appendChild(make("span", "file-name", file.path.split("/").pop() || file.path));
    metaWrap.appendChild(make("span", "file-sub", formatSize(file.size) + " · " + fileFolder(file.path)));
    button.title = file.path;
    button.append(badge, metaWrap);
    button.addEventListener("click", () => selectFile(kind, fileKey(file)));
    item.appendChild(button);
    fragment.appendChild(item);
  }
  list.replaceChildren(fragment);
  if (focusedPath) {
    const restored = [...list.querySelectorAll(".file-item")].find((node) => node.dataset.path === focusedPath);
    if (restored) restored.focus({ preventScroll: true });
  }
  empty.textContent = "此范围内暂无制品，可切换范围查看其他文件。";
  empty.hidden = files.length > 0;
}

function selectFile(kind, path) {
  const previous = kind === "artifact" ? state.artifactPath : state.filePath;
  if (previous !== path) state.previewModes[kind] = null;
  if (kind === "artifact") state.artifactPath = path;
  else state.filePath = path;
  renderFileList(kind);
  renderPreviewArea(kind);
  if (state.viewerOpen) renderViewer();
}

function previewRefs(kind, surface) {
  if (surface === "viewer") {
    return {
      body: $("viewerBody"),
      rendered: $("viewerRendered"),
      image: $("viewerImage"),
      audio: $("viewerAudio"),
      frame: $("viewerFrame"),
      modes: $("viewerModes")
    };
  }
  const isArtifact = kind === "artifact";
  return {
    body: $(isArtifact ? "artifactBody" : "fileBody"),
    rendered: $(isArtifact ? "artifactRendered" : "fileRendered"),
    audio: $(isArtifact ? "artifactAudio" : "fileAudio"),
    image: $(isArtifact ? "artifactImage" : "fileImage"),
    frame: $(isArtifact ? "artifactFrame" : "fileFrame"),
    modes: $(isArtifact ? "artifactModes" : "fileModes")
  };
}

function showPreviewStage(kind, which, surface) {
  const refs = previewRefs(kind, surface || "main");
  ["body", "rendered", "image", "frame", "audio"].forEach((name) => {
    refs[name].hidden = name !== which;
  });
  if (which !== "audio" && refs.audio.hasAttribute("src")) {
    refs.audio.pause();
    refs.audio.removeAttribute("src");
    refs.audio.load();
  }
  if (surface === "viewer") {
    $("viewerImageWrap").hidden = which !== "image";
  }
}

function renderPreviewModes(kind, file, surface) {
  const refs = previewRefs(kind, surface || "main");
  const supported = Boolean(file) && isRenderableFile(file);
  refs.modes.hidden = !supported;
  if (!supported) return;
  const mode = previewMode(kind, file);
  const isViewer = surface === "viewer";
  const selector = isViewer ? "[data-viewer-mode]" : "[data-preview-mode]";
  refs.modes.querySelectorAll(selector).forEach((button) => {
    const value = isViewer ? button.dataset.viewerMode : button.dataset.previewMode;
    button.setAttribute("aria-pressed", String(value === mode));
    if (value === "rendered") {
      button.textContent = MARKDOWN_EXT.test(file.path) ? "渲染" : "预览";
    } else {
      button.textContent = "源码";
    }
  });
}

function previewMessage(kind, message, surface) {
  const refs = previewRefs(kind, surface || "main");
  refs.body.textContent = message;
  showPreviewStage(kind, "body", surface);
}

function previewPending(kind, file, need, surface) {
  const refs = previewRefs(kind, surface || "main");
  const sizeError = previewSizeError(file, need);
  if (sizeError) {
    previewMessage(kind, sizeError, surface);
    return true;
  }
  const { record, data } = previewData(kind, file, need);
  if (data != null) return false;
  if (record && record.error) {
    previewMessage(kind, "预览失败：" + record.error, surface);
  } else {
    refs.body.textContent = "正在读取…";
    showPreviewStage(kind, "body", surface);
    if (!record || !record.pending.has(need)) void loadPreviewData(kind, file, need);
  }
  return true;
}

function renderSourcePreview(kind, file, surface) {
  if (previewPending(kind, file, "text", surface)) return;
  const { data } = previewData(kind, file, "text");
  const code = make("code", null, data || "（空文件）");
  const extension = file.path.split(".").pop().toLowerCase();
  const aliases = { mjs: "javascript", tsx: "typescript", jsonl: "json", svg: "xml" };
  if (data) highlightCode(code, aliases[extension] || extension);
  previewRefs(kind, surface).body.replaceChildren(code);
  showPreviewStage(kind, "body", surface);
}

function renderMarkdownPreview(kind, file, surface) {
  if (previewPending(kind, file, "text", surface)) return;
  const { data } = previewData(kind, file, "text");
  const rendered = previewRefs(kind, surface).rendered;
  const content = renderMarkdown(data || "", file);
  for (const table of content.querySelectorAll("table")) {
    const scroll = make("div", "preview-table-scroll");
    table.replaceWith(scroll);
    scroll.appendChild(table);
  }
  if (surface === "viewer") {
    const documentBody = make("div", "viewer-document");
    documentBody.appendChild(content);
    rendered.replaceChildren(documentBody);
  } else {
    rendered.replaceChildren(content);
  }
  showPreviewStage(kind, "rendered", surface);
}

function renderHtmlPreview(kind, file, surface) {
  if (previewPending(kind, file, "html", surface)) return;
  const { data } = previewData(kind, file, "html");
  const frame = previewRefs(kind, surface).frame;
  frame.srcdoc = data || "";
  showPreviewStage(kind, "frame", surface);
}

function renderImagePreview(kind, file, surface) {
  if (previewPending(kind, file, "image", surface)) return;
  const { data } = previewData(kind, file, "image");
  const image = previewRefs(kind, surface).image;
  image.onerror = () => {
    previewMessage(kind, "图片加载失败，或被浏览器安全策略拦截。若刚更新过任务台，请重启主机上的 StupidClaw 服务后刷新页面。", surface);
  };
  image.onload = () => { image.onerror = null; };
  image.src = data;
  image.alt = file.path.split("/").pop() || "图片预览";
  showPreviewStage(kind, "image", surface);
}

function renderAudioPreview(kind, file, surface) {
  if (previewPending(kind, file, "audio", surface)) return;
  const { data } = previewData(kind, file, "audio");
  const { audio } = previewRefs(kind, surface);
  if (audio.getAttribute("src") !== data) audio.src = data;
  showPreviewStage(kind, "audio", surface);
}

function renderPreviewSurface(kind, file, surface) {
  const mode = previewMode(kind, file);
  if (AUDIO_EXT.test(file.path)) {
    renderAudioPreview(kind, file, surface);
    return;
  }
  if (IMAGE_EXT.test(file.path)) {
    renderImagePreview(kind, file, surface);
    return;
  }
  if (SVG_EXT.test(file.path)) {
    if (mode === "rendered") renderImagePreview(kind, file, surface);
    else renderSourcePreview(kind, file, surface);
    return;
  }
  if (HTML_EXT.test(file.path)) {
    if (mode === "rendered") renderHtmlPreview(kind, file, surface);
    else renderSourcePreview(kind, file, surface);
    return;
  }
  if (MARKDOWN_EXT.test(file.path)) {
    if (mode === "rendered") renderMarkdownPreview(kind, file, surface);
    else renderSourcePreview(kind, file, surface);
    return;
  }
  if (!SOURCE_EXT.test(file.path)) {
    previewMessage(kind, "此文件格式不支持预览，请下载查看。", surface);
    return;
  }
  renderSourcePreview(kind, file, surface);
}

function renderPreviewArea(kind) {
  const isArtifact = kind === "artifact";
  const title = $(isArtifact ? "artifactTitle" : "fileTitle");
  const meta = $(isArtifact ? "artifactMeta" : "fileMeta");
  const download = $(isArtifact ? "artifactDownloadBtn" : "fileDownloadBtn");
  const prevButton = $(isArtifact ? "artifactPrevBtn" : "filePrevBtn");
  const nextButton = $(isArtifact ? "artifactNextBtn" : "fileNextBtn");
  const viewerButton = $(isArtifact ? "artifactViewerBtn" : "fileViewerBtn");
  const note = isArtifact ? $("artifactNote") : null;
  const files = filesForScope();
  const file = currentFile(kind);
  renderPreviewModes(kind, file, "main");

  if (!state.token) {
    title.textContent = isArtifact ? "选择一件制品" : "选择文件查看内容";
    meta.textContent = "";
    download.hidden = true;
    prevButton.hidden = true;
    nextButton.hidden = true;
    viewerButton.hidden = true;
    if (note) note.hidden = true;
    previewMessage(kind, isArtifact ? "从左侧选择一件制品，预览内容或下载文件。" : "选择文件后可预览文本、Markdown、HTML、SVG 与常见图片。", "main");
    return;
  }
  if (!file) {
    title.textContent = isArtifact ? "暂无制品" : "暂无文件";
    meta.textContent = "";
    download.hidden = true;
    prevButton.hidden = true;
    nextButton.hidden = true;
    viewerButton.hidden = true;
    if (note) note.hidden = true;
    previewMessage(kind, isArtifact ? "此范围内暂无制品，可切换范围查看。" : "此范围内暂无文件，可切换范围查看。", "main");
    return;
  }

  title.textContent = file.path.split("/").pop() || file.path;
  title.title = file.path;
  meta.textContent = formatSize(file.size);
  meta.title = file.path;
  download.hidden = false;
  download.onclick = () => { void downloadFile(file); };
  const multiple = files.length > 1;
  prevButton.hidden = !multiple;
  nextButton.hidden = !multiple;
  viewerButton.hidden = false;
  if (note) note.hidden = false;
  renderPreviewSurface(kind, file, "main");
}

function viewerNoteText(file) {
  if (!file) return "";
  if (isRenderableFile(file)) {
    return "← → 切换 · Esc 关闭 · 渲染预览在沙盒中静态展示，不执行脚本、不加载外部资源";
  }
  return "← → 切换 · Esc 关闭 · 文件来自 Agent 的本任务制品目录，任务台不上传、不写入主机文件";
}

function navigateSelection(kind, delta) {
  const files = filesForScope();
  if (files.length < 2) return;
  const current = kind === "artifact" ? state.artifactPath : state.filePath;
  let index = files.findIndex((file) => fileKey(file) === current);
  if (index === -1) index = 0;
  const target = files[(index + delta + files.length) % files.length];
  state.viewerImageActual = false;
  selectFile(kind, fileKey(target));
  if (state.viewerOpen) {
    const selected = [...document.querySelectorAll(".file-item")].find((node) => node.dataset.path === fileKey(target));
    if (selected) selected.scrollIntoView({ block: "nearest" });
  }
}

function openViewer(kind) {
  const file = currentFile(kind);
  if (!file) return;
  if (state.paletteOpen) closePalette();
  if (!$("brandOverlay").hidden) closeBrand();
  state.viewerOpen = true;
  state.viewerKind = kind;
  state.viewerImageActual = false;
  state.viewerReturnFocus = document.activeElement;
  $("viewerOverlay").hidden = false;
  setBackgroundInert(true);
  renderViewer();
  syncViewerFullscreen();
  $("viewerDialog").focus({ preventScroll: true });
  announce("已打开沉浸预览");
}

function closeViewer() {
  if (!state.viewerOpen) return;
  state.viewerOpen = false;
  showPreviewStage(state.viewerKind, "body", "viewer");
  $("viewerOverlay").hidden = true;
  $("viewerImageWrap").classList.remove("is-actual");
  state.viewerImageActual = false;
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  setBackgroundInert(false);
  const target = state.viewerReturnFocus;
  state.viewerReturnFocus = null;
  if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
  syncViewerFullscreen();
}

function renderViewer() {
  if (!state.viewerOpen) return;
  const kind = state.viewerKind;
  const file = currentFile(kind);
  if (!file) {
    closeViewer();
    return;
  }
  const files = filesForScope();
  const index = files.findIndex((item) => fileKey(item) === fileKey(file));
  const imageMode = IMAGE_EXT.test(file.path) || (SVG_EXT.test(file.path) && previewMode(kind, file) === "rendered");
  if (!imageMode) state.viewerImageActual = false;
  $("viewerTitle").textContent = file.path.split("/").pop() || file.path;
  $("viewerMeta").textContent = formatSize(file.size);
  $("viewerMeta").title = file.path;
  $("viewerIndex").textContent = files.length > 1 ? (index + 1) + " / " + files.length : "";
  $("viewerPrevBtn").hidden = files.length < 2;
  $("viewerNextBtn").hidden = files.length < 2;
  $("viewerDownloadBtn").onclick = () => { void downloadFile(file); };
  $("viewerSizeBtn").hidden = !imageMode;
  $("viewerSizeBtn").textContent = state.viewerImageActual ? "适应" : "1:1";
  $("viewerImageWrap").classList.toggle("is-actual", Boolean(state.viewerImageActual));
  $("viewerNote").textContent = viewerNoteText(file);
  renderPreviewModes(kind, file, "viewer");
  renderPreviewSurface(kind, file, "viewer");
}

function toggleViewerImageSize() {
  if ($("viewerSizeBtn").hidden) return;
  state.viewerImageActual = !state.viewerImageActual;
  $("viewerImageWrap").classList.toggle("is-actual", state.viewerImageActual);
  $("viewerSizeBtn").textContent = state.viewerImageActual ? "适应" : "1:1";
}

function syncViewerFullscreen() {
  const button = $("viewerFullscreenBtn");
  if (!button) return;
  const active = document.fullscreenElement === $("viewerDialog");
  const use = button.querySelector("use");
  if (use) use.setAttribute("href", active ? "#i-minimize" : "#i-maximize");
  button.setAttribute("aria-label", active ? "退出全屏" : "进入全屏");
  button.title = active ? "退出全屏" : "全屏";
}

async function toggleViewerFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $("viewerDialog").requestFullscreen();
  } catch {
    showToast("浏览器未允许全屏，当前已是沉浸预览");
  }
  syncViewerFullscreen();
}

function renderArtifacts() {
  renderFileList("artifact");
  renderPreviewArea("artifact");
}

function renderFiles() {
  renderFileList("file");
  renderPreviewArea("file");
}

/* ------------------------------ 渲染：日志 ------------------------------ */

function logKindLabel(kind) {
  if (kind === "status") return "状态";
  if (kind === "plan") return "计划";
  if (kind === "tool") return "工具";
  if (kind === "result") return "结果";
  if (kind === "error") return "错误";
  return "事件";
}

function logEntries(task) {
  const entries = [];
  for (const event of taskEvents(task)) {
    const detail = event.detail || {};
    const key = "seq-" + event.seq;
    if (detail.type === "status") {
      entries.push({ key, at: event.at, kind: "status", text: "状态 → " + statusLabel(detail.status) });
    } else if (detail.type === "plan") {
      entries.push({ key, at: event.at, kind: "plan", text: detail.text || "（空计划）" });
    } else if (detail.type === "model_fallback") {
      entries.push({ key, at: event.at, kind: "status", text: "模型回退 · " + detail.from + " → " + detail.to });
    } else if (detail.type === "tool_started") {
      const hint = firstLine(truncate(firstLine(detail.args || ""), 72));
      entries.push({
        key,
        at: event.at,
        kind: "tool",
        text: "开始 " + (detail.tool || "工具") + (hint ? " · " + hint : ""),
        detail: detail.args || ""
      });
    } else if (detail.type === "tool_finished") {
      entries.push({
        key,
        at: event.at,
        kind: "tool",
        text: (detail.isError ? "失败 " : "完成 ") + (detail.tool || "工具"),
        detail: detail.result || ""
      });
    }
  }
  if (task && task.result) entries.push({ key: "result", at: null, kind: "result", text: task.result });
  if (task && task.error) entries.push({ key: "error", at: null, kind: "error", text: task.error });
  return entries;
}

function buildLogDetail(entry) {
  const pre = make("pre", "log-detail");
  pre.textContent = truncate(entry.detail, 4000);
  if (entry.detail.length > 4000) pre.appendChild(make("span", "detail-warning", "\n内容较长，已截断显示"));
  return pre;
}

function renderLog() {
  const output = $("logOutput");
  const task = state.task;
  const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 60;
  const fragment = document.createDocumentFragment();
  if (!task) {
    const line = make("div", "log-line");
    line.dataset.kind = "status";
    line.appendChild(make("span", "log-gutter"));
    line.appendChild(make("span", "log-time", "--:--:--"));
    line.appendChild(make("span", "log-kind", "等待"));
    line.appendChild(make("span", "log-text", "执行一条消息后查看运行日志。"));
    fragment.appendChild(line);
  } else {
    for (const entry of logEntries(task)) {
      const expandable = Boolean(entry.detail);
      const open = expandable && state.expandedLogs.has(entry.key);
      const line = make("div", "log-line");
      line.dataset.kind = entry.kind;
      const gutter = make("span", "log-gutter");
      if (expandable) {
        const toggle = make("button", "log-toggle");
        toggle.type = "button";
        toggle.dataset.open = String(open);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.setAttribute("aria-label", (open ? "收起" : "展开") + " " + logKindLabel(entry.kind) + "详情");
        toggle.title = open ? "收起详情" : "展开详情";
        toggle.appendChild(iconEl("chevron-right", "icon log-toggle-icon"));
        toggle.addEventListener("click", () => {
          // 就地展开/收起，不重排整块日志，避免滚动位置跳动
          const next = !state.expandedLogs.has(entry.key);
          if (next) state.expandedLogs.add(entry.key);
          else state.expandedLogs.delete(entry.key);
          toggle.dataset.open = String(next);
          toggle.setAttribute("aria-expanded", String(next));
          toggle.setAttribute("aria-label", (next ? "收起" : "展开") + " " + logKindLabel(entry.kind) + "详情");
          toggle.title = next ? "收起详情" : "展开详情";
          const existing = line.nextElementSibling;
          if (next) line.after(buildLogDetail(entry));
          else if (existing && existing.classList.contains("log-detail")) existing.remove();
        });
        gutter.appendChild(toggle);
      }
      line.appendChild(gutter);
      line.appendChild(make("span", "log-time", entry.at ? formatClockSeconds(entry.at) : "结束"));
      line.appendChild(make("span", "log-kind", logKindLabel(entry.kind)));
      line.appendChild(make("span", "log-text", entry.text));
      fragment.appendChild(line);
      if (open) fragment.appendChild(buildLogDetail(entry));
    }
  }
  output.replaceChildren(fragment);
  $("logTitle").textContent = task
    ? BRANDS[state.brand].name + " · 消息 " + task.id.slice(0, 8) + " · 运行日志（只读）"
    : "运行日志（只读）";
  if (atBottom) output.scrollTop = output.scrollHeight;
}

function buildLogText() {
  const task = state.task;
  if (!task) return "";
  return logEntries(task)
    .map((entry) => (entry.at ? formatClockSeconds(entry.at) : "结束") + " [" + logKindLabel(entry.kind) + "] " + entry.text)
    .join("\n");
}

/* ------------------------------ 弹层：本机资源 ------------------------------ */

const SYS_POLL_MS = 2000;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return value.toFixed(digits) + " " + units[index];
}

function formatRate(bytesPerSec) {
  return formatBytes(bytesPerSec) + "/s";
}

function formatPercent(value) {
  return Number.isFinite(value) ? Math.round(value) + "%" : "—";
}

function meterLevel(value) {
  if (!Number.isFinite(value)) return "normal";
  if (value >= 90) return "high";
  if (value >= 75) return "warn";
  return "normal";
}

function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return days + " 天 " + hours + " 小时";
  if (hours > 0) return hours + " 小时 " + minutes + " 分";
  return Math.max(1, minutes) + " 分钟";
}

function platformLabel(platform) {
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  if (platform === "win32") return "Windows";
  return platform || "本机";
}

function diskIoText(io) {
  if (!io) return { text: "读不到磁盘读写计数器", busy: false, icon: "alert" };
  const parts = [];
  if (io.readBytesPerSec != null) parts.push("读 " + formatRate(io.readBytesPerSec));
  if (io.writeBytesPerSec != null) parts.push("写 " + formatRate(io.writeBytesPerSec));
  if (!parts.length) parts.push("吞吐 " + formatRate(io.bytesPerSec));
  parts.push(io.opsPerSec + " IOPS");
  return { text: parts.join(" · "), busy: io.bytesPerSec > 1024 * 1024, icon: "hard-drive" };
}

function buildSysItem(item) {
  const box = make("div", "sys-item");
  const head = make("div", "sys-item-head");
  head.appendChild(make("span", "sys-item-label", item.label));
  head.appendChild(make("span", "sys-item-value", item.value));
  box.appendChild(head);
  if (Number.isFinite(item.percent)) {
    const meter = make("div", "sys-meter");
    const bar = make("i");
    bar.style.width = Math.max(1, Math.min(100, item.percent)) + "%";
    bar.dataset.level = meterLevel(item.percent);
    meter.appendChild(bar);
    box.appendChild(meter);
  }
  if (item.meta) box.appendChild(make("div", "sys-item-meta", item.meta));
  if (item.io) {
    const row = make("div", "sys-io");
    row.dataset.busy = String(Boolean(item.io.busy));
    row.appendChild(iconEl(item.io.icon));
    row.appendChild(make("span", "", item.io.text));
    box.appendChild(row);
  }
  return box;
}

function renderSystemPanel(snapshot) {
  const body = $("sysPopBody");
  if (!snapshot) {
    body.replaceChildren(make("p", "sys-loading", "正在采样本机资源…"));
    return;
  }
  const cpu = snapshot.cpu || {};
  const memory = snapshot.memory || {};
  const disk = snapshot.disk || {};
  const items = [];
  items.push({
    label: "CPU",
    value: formatPercent(cpu.usage),
    percent: cpu.usage,
    meta: [
      cpu.cores ? cpu.cores + " 核" : "",
      Array.isArray(cpu.load) && cpu.load.length
        ? "负载 " + cpu.load.map((value) => Number(value).toFixed(2)).join(" · ")
        : ""
    ].filter(Boolean).join(" · ")
  });
  items.push({
    label: "内存",
    value: formatPercent(memory.usage),
    percent: memory.usage,
    meta: formatBytes(memory.used) + " / " + formatBytes(memory.total) + " · 可用 " + formatBytes(memory.available)
  });
  items.push({
    label: "硬盘",
    value: disk.total ? formatPercent(disk.usage) : "—",
    percent: disk.usage,
    meta: disk.total
      ? formatBytes(disk.used) + " / " + formatBytes(disk.total) + " · 可用 " + formatBytes(disk.available)
      : "读不到磁盘容量信息",
    io: diskIoText(disk.io)
  });
  body.replaceChildren(...items.map(buildSysItem));
  $("sysPopSub").textContent = platformLabel(snapshot.platform) + " · 已运行 " + formatUptime(snapshot.uptime);
  $("sysPopFoot").textContent = "更新于 " + formatClockSeconds(snapshot.at) + " · 每 2 秒自动刷新";
}

async function pollSystem() {
  if (!state.sysOpen || state.sysBusy) return;
  state.sysBusy = true;
  try {
    const data = await apiSystem();
    if (state.sysOpen) renderSystemPanel(data);
  } catch (error) {
    if (!state.sysOpen) return;
    const message = error && error.status === 401 ? "访问密钥无效，请重新连接。" : "读取失败：" + (error && error.message ? error.message : "未知错误");
    $("sysPopBody").replaceChildren(make("p", "sys-loading", message));
    $("sysPopSub").textContent = "未连接";
  } finally {
    state.sysBusy = false;
  }
}

function openSystem() {
  if (state.sysOpen) return;
  if (state.paletteOpen) closePalette();
  if (!$("brandOverlay").hidden) closeBrand();
  if (state.taskListOpen) closeTaskList();
  state.sysOpen = true;
  $("sysPopover").hidden = false;
  $("sysBtn").setAttribute("aria-expanded", "true");
  $("sysPopSub").textContent = "正在采样…";
  $("sysPopFoot").textContent = "每 2 秒自动刷新";
  renderSystemPanel(null);
  void pollSystem();
  state.sysTimer = setInterval(() => { void pollSystem(); }, SYS_POLL_MS);
}

function closeSystem() {
  if (!state.sysOpen) return;
  state.sysOpen = false;
  $("sysPopover").hidden = true;
  $("sysBtn").setAttribute("aria-expanded", "false");
  if (state.sysTimer) {
    clearInterval(state.sysTimer);
    state.sysTimer = null;
  }
}

function toggleSystem() {
  if (state.sysOpen) closeSystem();
  else openSystem();
}

/* ------------------------------ 渲染：状态栏 / 输入区 ------------------------------ */

function renderStatusbar() {
  const task = state.task;
  $("statusTask").textContent = task ? "消息 " + task.id.slice(0, 8) : "消息 —";
  $("statusCreated").textContent = task ? "创建 " + formatDateTime(task.createdAt) : "创建 —";
  $("statusEvents").textContent = "事件 " + (task ? taskEvents(task).length : 0);
  $("statusBrand").textContent = BRANDS[state.brand].name + " · 远程任务台";
}

function runningWebMessage() {
  const session = currentSession();
  return session?.source === "web" ? session.messages.find((message) => message.status === "running") : null;
}

let submittingPrompt = false;

function renderComposerState() {
  const task = state.task;
  const active = Boolean(task) && (task.status === "queued" || task.status === "running");
  const retryable = Boolean(task) && (task.status === "failed" || task.status === "cancelled");
  document.querySelectorAll('[data-action="cancel"]').forEach((node) => { node.hidden = !active; });
  document.querySelectorAll('[data-action="retry"]').forEach((node) => { node.hidden = !retryable; });
  $("interruptBtn").hidden = !active;
  const running = runningWebMessage();
  const hasFiles = draftFiles.length > 0;
  const ready = !submittingPrompt && (hasFiles || Boolean($("promptInput").value.trim()));
  $("attachBtn").disabled = submittingPrompt;
  $("sendBtn").disabled = !ready;
  $("sendBtn").title = running ? (hasFiles ? "排队发送附件" : "追加指令（Steer）") : "提交任务";
  $("sendBtn").setAttribute("aria-busy", String(submittingPrompt));
  const sendIcon = $("sendBtn").querySelector("svg");
  sendIcon.classList.toggle("spinning", submittingPrompt && hasFiles);
  sendIcon.firstElementChild.setAttribute("href", submittingPrompt && hasFiles ? "#i-loader" : "#i-arrow-up");
  $("sendBtn").setAttribute("aria-label", $("sendBtn").title);
  $("followUpBtn").hidden = !running || hasFiles;
  $("followUpBtn").disabled = !ready;
  $("composerHint").textContent = hasFiles
    ? (submittingPrompt ? "正在处理附件…" : running ? "附件将随下一条消息排队发送" : "文档将在浏览器转换后随原件发送")
    : running
    ? "发送键追加到当前回合 · Alt+Enter 排队执行"
    : "Enter 发送 · Shift+Enter 换行";
}

/* ------------------------------ 视图切换 ------------------------------ */

function syncTabState() {
  document.querySelectorAll("[data-tab]").forEach((button) => {
    const active = button.dataset.tab === state.tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  ["screen", "artifacts", "files", "log"].forEach((name) => {
    const panel = $("panel-" + name);
    if (panel) panel.hidden = name !== state.tab;
  });
}

function setTab(tab, options) {
  const opts = options || {};
  state.tab = TABS[tab] ? tab : "screen";
  if (state.tab !== "artifacts") $("artifactAudio").pause();
  if (state.tab !== "files") $("fileAudio").pause();
  syncTabState();
  if (!opts.fromPane && state.layout === "compact" && state.pane !== "chat") state.pane = state.tab;
  syncPaneUI();
  $("boardView").dataset.pane = state.layout === "compact" ? state.pane : "chat";
  updateWorkspaceTitle();
  if (state.tab === "screen") renderScreen();
  if (state.tab === "artifacts") renderArtifacts();
  if (state.tab === "files") renderFiles();
  if (state.tab === "log") renderLog();
}

function setPane(pane) {
  state.pane = PANES.includes(pane) ? pane : "chat";
  if (state.layout === "compact" && state.pane === "chat") {
    $("artifactAudio").pause();
    $("fileAudio").pause();
  }
  if (state.pane !== "chat") setTab(state.pane, { fromPane: true });
  syncPaneUI();
  $("boardView").dataset.pane = state.layout === "compact" ? state.pane : "chat";
  updateWorkspaceTitle();
  if (state.layout === "compact" && state.pane === "chat") {
    renderStream();
    renderRoadmap();
  }
}

/* ------------------------------ 弹层：品牌预览 ------------------------------ */

function hideOverlays() {
  closeSystem();
  if (state.paletteOpen) {
    state.paletteOpen = false;
    $("paletteOverlay").hidden = true;
    state.paletteReturnFocus = null;
  }
  $("brandOverlay").hidden = true;
  $("brandBtn").setAttribute("aria-expanded", "false");
  $("paletteInput").setAttribute("aria-expanded", "false");
  state.brandReturnFocus = null;
  setBackgroundInert(false);
}

function isBoardVisible() {
  return !$("boardView").hidden;
}

function setBackgroundInert(inert) {
  ["boardView", "loginView"].forEach((id) => {
    const node = $(id);
    if (!node) return;
    if (inert) node.setAttribute("inert", "");
    else node.removeAttribute("inert");
  });
}

function openBrand() {
  if (state.paletteOpen) closePalette();
  closeSystem();
  closeSystem();
  state.brandReturnFocus = document.activeElement;
  $("brandOverlay").hidden = false;
  $("brandBtn").setAttribute("aria-expanded", "true");
  setBackgroundInert(true);
  const selected = document.querySelector('[data-brand-option][aria-checked="true"]');
  if (selected) selected.focus();
}

function closeBrand() {
  $("brandOverlay").hidden = true;
  $("brandBtn").setAttribute("aria-expanded", "false");
  setBackgroundInert(false);
  if (state.brandReturnFocus && typeof state.brandReturnFocus.focus === "function") {
    state.brandReturnFocus.focus();
  }
  state.brandReturnFocus = null;
}

/* ------------------------------ 弹层：命令面板 ------------------------------ */

function paletteAdd(items, group, label, hint, icon, run, keywords) {
  items.push({ group, label, hint, icon, run, keywords: (keywords || []).join(" ") });
}

function buildPaletteItems() {
  const items = [];
  const task = state.task;
  paletteAdd(items, "会话", "新建会话", "", "square-plus", () => { void createSession(); }, ["会话", "新建", "session"]);
  paletteAdd(items, "会话", state.taskListOpen ? "收起会话列表" : "展开会话列表", "", "list-todo", toggleTaskList, ["会话", "列表"]);
  paletteAdd(items, "会话", "聚焦输入框", "", "corner-down-left", () => focusComposer(false), ["输入", "聚焦", "focus"]);
  paletteAdd(items, "任务", "刷新任务数据", "R", "refresh", () => { void refresh().then(() => showToast("已刷新")); }, ["刷新", "reload"]);
  if (task) {
    paletteAdd(items, "会话", "复制当前会话链接", "", "copy", () => { void copyText(taskLink(), "会话链接已复制"); }, ["链接", "分享"]);
    if (task.status === "queued" || task.status === "running") {
      paletteAdd(items, "任务", "取消当前任务", "", "square", () => { void cancelCurrent(); }, ["取消", "中断"]);
    }
    if (task.status === "failed" || task.status === "cancelled") {
      paletteAdd(items, "任务", "重试当前任务", "", "refresh", () => { void retryCurrent(); }, ["重试"]);
    }
  }
  paletteAdd(items, "界面", state.theme === "dark" ? "切换到白昼主题" : "切换到暗夜主题", "", state.theme === "dark" ? "sun" : "moon", () => toggleTheme(), ["主题", "theme"]);
  Object.entries(BRANDS).forEach(([key, brand]) => {
    paletteAdd(items, "品牌预览", "切换到 " + brand.name, brand.tag, "sparkles", () => applyBrand(key), ["品牌", "brand", key]);
  });
  paletteAdd(items, "面板", "打开 对话", "", "sparkles", () => openPane("chat"), ["对话", "任务"]);
  paletteAdd(items, "面板", "打开 屏幕", "", "monitor", () => openPane("screen"), ["屏幕"]);
  paletteAdd(items, "面板", "打开 制品", "", "layers", () => openPane("artifacts"), ["制品"]);
  paletteAdd(items, "面板", "打开 文件", "", "folder", () => openPane("files"), ["文件"]);
  paletteAdd(items, "面板", "打开 日志", "", "terminal", () => openPane("log"), ["日志"]);
  paletteAdd(items, "连接", "退出任务台", "", "x", () => disconnect(), ["退出", "登出"]);
  state.paletteItems = items;
}

function paletteQueryMatches(item, query) {
  if (!query) return true;
  const haystack = (item.group + " " + item.label + " " + (item.hint || "") + " " + item.keywords).toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

function openPalette() {
  if (state.paletteOpen) return;
  if (!isBoardVisible()) return;
  closeSystem();
  if (!$("brandOverlay").hidden) closeBrand();
  state.paletteOpen = true;
  state.paletteReturnFocus = document.activeElement;
  $("paletteOverlay").hidden = false;
  setBackgroundInert(true);
  $("paletteInput").value = "";
  $("paletteInput").setAttribute("aria-expanded", "true");
  buildPaletteItems();
  state.paletteIndex = 0;
  renderPalette();
  $("paletteInput").focus();
}

function closePalette() {
  if (!state.paletteOpen) return;
  state.paletteOpen = false;
  $("paletteOverlay").hidden = true;
  $("paletteInput").setAttribute("aria-expanded", "false");
  $("paletteInput").removeAttribute("aria-activedescendant");
  setBackgroundInert(false);
  if (state.paletteReturnFocus && typeof state.paletteReturnFocus.focus === "function") {
    state.paletteReturnFocus.focus();
  }
  state.paletteReturnFocus = null;
}

function filteredPaletteItems() {
  const query = $("paletteInput").value.trim();
  return state.paletteItems.filter((item) => paletteQueryMatches(item, query));
}

function renderPalette() {
  const list = $("paletteList");
  const items = filteredPaletteItems();
  if (!items.length) {
    list.replaceChildren(make("div", "palette-empty", "没有匹配的命令"));
    $("paletteInput").removeAttribute("aria-activedescendant");
    return;
  }
  if (state.paletteIndex >= items.length) state.paletteIndex = items.length - 1;
  if (state.paletteIndex < 0) state.paletteIndex = 0;
  const fragment = document.createDocumentFragment();
  let currentGroup = "";
  items.forEach((item, index) => {
    if (item.group !== currentGroup) {
      currentGroup = item.group;
      fragment.appendChild(make("div", "palette-group", currentGroup));
    }
    const button = make("button", "palette-item");
    button.type = "button";
    button.id = "palette-opt-" + index;
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(index === state.paletteIndex));
    button.appendChild(iconEl(item.icon, "icon"));
    button.appendChild(make("span", null, item.label));
    if (item.hint) button.appendChild(make("span", "palette-hint", item.hint));
    button.addEventListener("click", () => {
      closePalette();
      item.run();
    });
    fragment.appendChild(button);
  });
  list.replaceChildren(fragment);
  const selected = list.querySelectorAll(".palette-item")[state.paletteIndex];
  if (selected) {
    selected.scrollIntoView({ block: "nearest" });
    $("paletteInput").setAttribute("aria-activedescendant", selected.id);
  }
}

function runPaletteSelection() {
  const items = filteredPaletteItems();
  const item = items[state.paletteIndex];
  if (!item) return;
  closePalette();
  item.run();
}

function openPane(pane) {
  if (state.layout === "compact") setPane(pane);
  else if (pane === "chat") {
    closeTaskList();
    $("stream").scrollTop = $("stream").scrollHeight;
  } else setTab(pane);
}

/* ------------------------------ 行为：任务操作 ------------------------------ */

function toggleTheme() {
  applyTheme(state.theme === "dark" ? "light" : "dark");
}

async function submitPrompt({ followUp = false } = {}) {
  const input = $("promptInput");
  const text = input.value.trim();
  if (!text && !draftFiles.length) {
    input.focus();
    return;
  }
  if (!state.token || submittingPrompt) return;
  const sessionId = state.sessionId;
  const token = state.token;
  const running = runningWebMessage();
  const files = draftFiles;
  const steer = !followUp && !files.length && running;
  const selection = modelCatalog && modelRef ? { model: modelRef, thinkingLevel } : {};
  const draft = input.value;
  submittingPrompt = true;
  renderDraftFiles();
  try {
    const attachments = files.length ? await prepareAttachments(files) : [];
    if (state.token !== token || state.sessionId !== sessionId) return;
    const result = steer ? await apiSteer(steer.taskId, text) : await apiSubmit(text, sessionId, attachments, selection);
    if (state.token !== token) return;
    if (draftFiles === files) draftFiles = [];
    if (state.sessionId !== sessionId) return;
    if (input.value === draft) input.value = "";
    autoGrow();
    const message = steer ? "追加指令已进入当前回合" : running ? "下一条消息已排队" : "任务已提交";
    showToast(message);
    announce(message);
    if (result && result.id && !running) {
      state.selectedId = result.id;
      if (!state.sessionId && result.sessionId) state.sessionId = result.sessionId;
      state.task = null;
      updateTaskUrl();
    }
    await refresh();
    if (state.layout === "compact") setPane("chat");
    input.focus();
  } catch (error) {
    if (error.status === 401) disconnect("访问密钥无效，请重新连接。");
    else {
      showToast(error.message, "error");
      if (error.status === 409) await refresh();
    }
  } finally {
    submittingPrompt = false;
    renderDraftFiles();
  }
}

async function cancelCurrent() {
  const task = state.task;
  if (!task || !(task.status === "queued" || task.status === "running")) return;
  await cancelTask(task.id);
}

async function cancelTask(id, queuedOnly = false) {
  try {
    await apiCancel(id, queuedOnly);
    showToast("已发送取消请求");
    announce("已发送取消请求");
    await refresh();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function retryCurrent() {
  const task = state.task;
  if (!task || !(task.status === "failed" || task.status === "cancelled")) return;
  try {
    const result = await apiRetry(task.id);
    showToast("已创建重试任务");
    announce("已创建重试任务");
    if (result && result.id) {
      state.selectedId = result.id;
      state.task = null;
      updateTaskUrl();
    }
    await refresh();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function autoGrow() {
  const input = $("promptInput");
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 128) + "px";
}

function handleQuickChip(event) {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.template === "report") {
    const input = $("promptInput");
    input.value = "生成一份 Markdown 报告，保存到本次任务的 artifacts 目录并作为制品交付，最后列出文件路径。";
    autoGrow();
    renderComposerState();
    focusComposer(true);
    return;
  }
  const action = button.dataset.action;
  if (action === "cancel") void cancelCurrent();
  else if (action === "retry") void retryCurrent();
  else if (action === "copy") void copyText(taskLink(), "会话链接已复制");
}

/* ------------------------------ 键盘与焦点 ------------------------------ */

function handlePromptKeydown(event) {
  if (event.isComposing) return;
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void submitPrompt({ followUp: event.altKey });
  }
}

function handleGlobalKeydown(event) {
  const key = event.key.toLowerCase();
  if (state.viewerOpen) {
    if ((event.metaKey || event.ctrlKey) && key === "k") {
      event.preventDefault();
      closeViewer();
      openPalette();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeViewer();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      navigateSelection(state.viewerKind, -1);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      navigateSelection(state.viewerKind, 1);
      return;
    }
  }
  if ((event.metaKey || event.ctrlKey) && key === "k") {
    event.preventDefault();
    if (state.paletteOpen) closePalette();
    else openPalette();
    return;
  }
  if (event.key === "Escape") {
    if (state.paletteOpen) {
      event.preventDefault();
      closePalette();
      return;
    }
    if (state.sysOpen) {
      event.preventDefault();
      closeSystem();
      return;
    }
    if (state.sysOpen) {
      event.preventDefault();
      closeSystem();
      return;
    }
    if (!$("brandOverlay").hidden) {
      event.preventDefault();
      closeBrand();
      return;
    }
    if (state.taskListOpen) closeTaskList();
  }
}

function trapTab(event) {
  if (event.key !== "Tab") return;
  const container = event.currentTarget;
  const focusables = [...container.querySelectorAll(
    "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"
  )].filter((node) => node.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function handleTabsKeydown(event) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const tabs = [...document.querySelectorAll("[data-tab]")];
  const current = tabs.indexOf(event.currentTarget);
  let next = current;
  if (event.key === "ArrowLeft") next = current <= 0 ? tabs.length - 1 : current - 1;
  else if (event.key === "ArrowRight") next = current >= tabs.length - 1 ? 0 : current + 1;
  else if (event.key === "Home") next = 0;
  else next = tabs.length - 1;
  const target = tabs[next];
  if (!target) return;
  setTab(target.dataset.tab);
  target.focus();
}

function handleBrandKeydown(event) {
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  const options = [...document.querySelectorAll("[data-brand-option]")];
  const current = options.indexOf(event.currentTarget);
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  const next = (current + (forward ? 1 : -1) + options.length) % options.length;
  options[next].focus();
  applyBrand(options[next].dataset.brandOption, { announce: false });
  announce("品牌预览：" + BRANDS[options[next].dataset.brandOption].name);
}

/* ------------------------------ 事件绑定 ------------------------------ */

function bindEvents() {
  $("loginForm").addEventListener("submit", (event) => {
    event.preventDefault();
    void enter($("tokenInput").value);
  });
  ["loginThemeBtn", "themeBtn"].forEach((id) => {
    $(id).addEventListener("click", toggleTheme);
  });

  $("brandBtn").addEventListener("click", openBrand);
  $("brandCloseBtn").addEventListener("click", closeBrand);
  $("brandOverlay").addEventListener("click", (event) => {
    if (event.target === $("brandOverlay")) closeBrand();
  });
  $("brandOverlay").addEventListener("keydown", trapTab);
  document.querySelectorAll("[data-brand-option]").forEach((button) => {
    button.addEventListener("click", () => {
      applyBrand(button.dataset.brandOption);
      closeBrand();
    });
    button.addEventListener("keydown", handleBrandKeydown);
  });

  document.querySelectorAll("[data-open-desktop]").forEach((button) => {
    button.addEventListener("click", openDesktopPreview);
  });
  bindDesktopInput();
  $("desktopPreview").addEventListener("close", () => {
    releaseDesktopControl();
    $("desktopTools").open = false;
    scheduleDesktopFrame(8000);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) releaseDesktopControl();
    scheduleDesktopFrame();
  });
  window.addEventListener("pagehide", () => releaseDesktopControl());
  compactDesktopDock.addEventListener("change", () => scheduleDesktopFrame());
  $("sysBtn").addEventListener("click", toggleSystem);
  $("sysRefreshBtn").addEventListener("click", () => { void pollSystem(); });
  document.addEventListener("click", (event) => {
    if (!state.sysOpen) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest("#sysPopover, #sysBtn")) return;
    closeSystem();
  });

  $("sysBtn").addEventListener("click", toggleSystem);
  $("sysRefreshBtn").addEventListener("click", () => { void pollSystem(); });
  document.addEventListener("click", (event) => {
    if (!state.sysOpen) return;
    const target = event.target;
    if (target && typeof target.closest === "function" && target.closest("#sysPopover, #sysBtn")) return;
    closeSystem();
  });

  $("paletteBtn").addEventListener("click", openPalette);
  $("paletteOverlay").addEventListener("click", (event) => {
    if (event.target === $("paletteOverlay")) closePalette();
  });
  $("paletteOverlay").addEventListener("keydown", trapTab);
  $("paletteInput").addEventListener("input", () => {
    state.paletteIndex = 0;
    renderPalette();
  });
  $("paletteInput").addEventListener("keydown", (event) => {
    const items = filteredPaletteItems();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      state.paletteIndex = items.length ? (state.paletteIndex + 1) % items.length : 0;
      renderPalette();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      state.paletteIndex = items.length ? (state.paletteIndex - 1 + items.length) % items.length : 0;
      renderPalette();
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPaletteSelection();
    }
  });

  document.querySelectorAll("[data-sim-btn]").forEach((button) => {
    button.addEventListener("click", () => applySim(button.dataset.simBtn, { announce: true }));
  });
  ["newSessionInlineBtn"].forEach((id) => {
    $(id).addEventListener("click", () => { void createSession(); });
  });
  $("sessionSwitcherBtn").addEventListener("click", toggleTaskList);
  $("roadmapToggle").addEventListener("click", () => setRoadmapOpen(!state.roadmapOpen));

  document.querySelectorAll("[data-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      setTab(button.dataset.tab);
      if (state.layout === "compact") setPane(button.dataset.tab);
    });
    button.addEventListener("keydown", handleTabsKeydown);
  });
  document.querySelectorAll("[data-pane-target]").forEach((button) => {
    button.addEventListener("click", () => setPane(button.dataset.paneTarget));
  });
  document.querySelectorAll("[data-preview-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const kind = button.dataset.previewKind;
      state.previewModes[kind] = button.dataset.previewMode;
      renderPreviewArea(kind);
      if (state.viewerOpen && state.viewerKind === kind) renderViewer();
    });
  });
  document.querySelectorAll("[data-viewer-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const kind = state.viewerKind;
      state.previewModes[kind] = button.dataset.viewerMode;
      renderPreviewArea(kind);
      renderViewer();
    });
  });
  [["artifact", "artifactPrevBtn", -1], ["artifact", "artifactNextBtn", 1],
   ["file", "filePrevBtn", -1], ["file", "fileNextBtn", 1]].forEach(([kind, id, delta]) => {
    $(id).addEventListener("click", () => navigateSelection(kind, delta));
  });
  $("artifactViewerBtn").addEventListener("click", () => openViewer("artifact"));
  $("fileViewerBtn").addEventListener("click", () => openViewer("file"));
  ["artifactImage", "fileImage"].forEach((id) => {
    $(id).addEventListener("dblclick", () => {
      const kind = id.startsWith("artifact") ? "artifact" : "file";
      if (currentFile(kind)) openViewer(kind);
    });
  });
  $("viewerCloseBtn").addEventListener("click", closeViewer);
  $("viewerPrevBtn").addEventListener("click", () => navigateSelection(state.viewerKind, -1));
  $("viewerNextBtn").addEventListener("click", () => navigateSelection(state.viewerKind, 1));
  $("viewerFullscreenBtn").addEventListener("click", () => { void toggleViewerFullscreen(); });
  $("viewerSizeBtn").addEventListener("click", toggleViewerImageSize);
  $("viewerImage").addEventListener("click", toggleViewerImageSize);
  $("viewerOverlay").addEventListener("keydown", trapTab);
  $("viewerOverlay").addEventListener("click", (event) => {
    if (event.target === $("viewerOverlay")) closeViewer();
  });
  let viewerTouchX = null;
  let viewerTouchY = null;
  $("viewerStage").addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1) return;
    viewerTouchX = event.touches[0].clientX;
    viewerTouchY = event.touches[0].clientY;
  }, { passive: true });
  $("viewerStage").addEventListener("touchend", (event) => {
    if (viewerTouchX == null) return;
    const deltaX = event.changedTouches[0].clientX - viewerTouchX;
    const deltaY = event.changedTouches[0].clientY - (viewerTouchY == null ? 0 : viewerTouchY);
    viewerTouchX = null;
    viewerTouchY = null;
    if (Math.abs(deltaX) > 56 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4 && filesForScope().length > 1) {
      navigateSelection(state.viewerKind, deltaX < 0 ? 1 : -1);
    }
  }, { passive: true });
  document.addEventListener("fullscreenchange", syncViewerFullscreen);

  const audioPlayers = ["artifactAudio", "fileAudio", "viewerAudio"].map($);
  audioPlayers.forEach((audio) => {
    audio.addEventListener("play", () => {
      audioPlayers.forEach((other) => { if (other !== audio) other.pause(); });
    });
    audio.addEventListener("error", () => {
      if (!audio.hidden && audio.hasAttribute("src")) showToast("音频无法播放，请检查文件或下载后播放。", "error");
    });
  });
  $("followUpBtn").addEventListener("click", () => { void submitPrompt({ followUp: true }); });
  const settings = $("modelSettings");
  settings.addEventListener("toggle", ({ newState }) => {
    const open = newState === "open";
    $("composerSettings").setAttribute("aria-expanded", String(open));
    if (open) {
      showSettingsSection("");
      $("settingsMain").querySelector("button").focus();
      void loadModelCatalog(state.enterVersion, true);
    }
  });
  $("settingsMain").addEventListener("click", (event) => {
    const section = event.target.closest("[data-setting]")?.dataset.setting;
    if (section) showSettingsSection(section === settingsSection ? "" : section);
  });
  $("settingsSearch").addEventListener("input", () => {
    filterModelChoices();
    positionSettings();
  });
  $("settingsBack").addEventListener("click", () => {
    const section = settingsSection;
    showSettingsSection("");
    $("settingsMain").querySelector(`[data-setting="${section}"]`).focus();
  });
  window.addEventListener("resize", () => {
    if (settings.matches(":popover-open")) positionSettings();
  });
  const attachmentInput = $("attachmentInput");
  $("attachBtn").addEventListener("click", () => attachmentInput.click());
  attachmentInput.addEventListener("change", () => {
    addDraftFiles(attachmentInput.files);
    attachmentInput.value = "";
  });
  $("promptInput").addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files || [])].filter((file) => IMAGE_EXT.test(file.name));
    if (files.length) addDraftFiles(files);
  });
  $("composerForm").addEventListener("submit", (event) => {
    event.preventDefault();
    void submitPrompt();
  });
  $("promptInput").addEventListener("input", () => {
    autoGrow();
    renderComposerState();
  });
  $("promptInput").addEventListener("keydown", handlePromptKeydown);
  $("interruptBtn").addEventListener("click", () => { void cancelCurrent(); });
  $("quickChips").addEventListener("click", handleQuickChip);

  $("logCopyBtn").addEventListener("click", () => {
    const text = buildLogText();
    if (!text) { showToast("当前还没有可复制的日志", "error"); return; }
    void copyText(text, "日志已复制");
  });

  window.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("resize", updateLayout);
  window.addEventListener("online", () => {
    if (state.token && !state.connected) connectEvents();
  });
  window.addEventListener("offline", () => setConnection("网络已断开，等待恢复", false));
  const media = window.matchMedia("(max-width: 1023px)");
  if (typeof media.addEventListener === "function") media.addEventListener("change", updateLayout);
}

/* ------------------------------ 启动 ------------------------------ */

function boot() {
  applyTheme(readStore(THEME_KEY) === "dark" ? "dark" : "light", { persist: false, announce: false });
  applyBrand(readStore(BRAND_KEY) || "veloce", { persist: false, announce: false });
  applySim("desktop");
  bindEvents();
  updateLayout();
  syncTabState();
  let saved = null;
  try { saved = sessionStorage.getItem(TOKEN_KEY); } catch { /* 忽略 */ }
  if (saved && saved.length >= 16) {
    void enter(saved);
  } else {
    $("tokenInput").focus();
  }
}

boot();

$("jumpLatestBtn").addEventListener("click", () => {
  $("stream").scrollTo({ top: $("stream").scrollHeight, behavior: "instant" });
});
