import { api, openEventStream } from "./api.js";
import { renderApprovals } from "./approval-ui.js";
import { createComposer } from "./composer.js";
import {
  entriesFromThread,
  extractThreadId,
  extractThreads,
  extractTurnId,
  mergeNotification,
  notificationToUpdate,
} from "./model.js";
import { renderTimeline } from "./timeline.js";
import {
  byId,
  renderPreviews,
  renderThreads,
  setConnection,
  setDrawer,
  setText,
  showToast,
} from "./ui.js";

const state = {
  bootstrap: null,
  threads: [],
  activeThreadId: null,
  activeTurnId: null,
  entries: [],
  pendingRequests: new Map(),
  busy: false,
};

const timeline = byId("timeline");
const connectionStatus = byId("connection-status");
const composer = createComposer({ api, onError: (error) => showToast(error.message) });
let renderFrame;
let searchTimer;
let closeEvents = () => {};

function activeThread() {
  return state.threads.find((thread) => thread.id === state.activeThreadId) ?? null;
}

function scheduleTimelineRender() {
  if (renderFrame) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = null;
    renderTimeline(timeline, state.entries);
  });
}

function render() {
  const thread = activeThread();
  renderThreads(byId("thread-list"), state.threads, state.activeThreadId, openThread);
  renderApprovals(byId("approval-region"), [...state.pendingRequests.values()], respondToRequest);
  setText(byId("thread-title"), thread?.title ?? (state.activeThreadId ? "Codex 会话" : "新会话"));
  setText(byId("thread-kicker"), state.activeTurnId ? "RUNNING" : state.activeThreadId ? "THREAD" : "READY");
  byId("send-prompt").hidden = Boolean(state.activeTurnId);
  byId("steer-turn").hidden = !state.activeTurnId;
  byId("interrupt-turn").hidden = !state.activeTurnId;
  byId("send-prompt").disabled = state.busy;
  byId("steer-turn").disabled = state.busy;
  byId("interrupt-turn").disabled = state.busy;
  scheduleTimelineRender();
}

async function loadThreads(searchTerm = "") {
  const response = await api.rpc("thread/list", searchTerm ? { searchTerm, limit: 50 } : { limit: 50 });
  state.threads = extractThreads(response.result);
  render();
}

async function refreshActiveThread({ quiet = false } = {}) {
  if (!state.activeThreadId) return;
  try {
    const response = await api.rpc("thread/read", { threadId: state.activeThreadId, includeTurns: true });
    state.entries = entriesFromThread(response.result);
    render();
  } catch (error) {
    if (!quiet) showToast(error.message);
  }
}

async function openThread(thread) {
  if (state.busy) return;
  state.activeThreadId = thread.id;
  state.activeTurnId = null;
  state.entries = [];
  setDrawer(false);
  render();
  try {
    await api.rpc("thread/resume", { threadId: thread.id });
    await refreshActiveThread();
    composer.focus();
  } catch (error) {
    showToast(error.message);
  }
}

function startNewThread() {
  state.activeThreadId = null;
  state.activeTurnId = null;
  state.entries = [];
  setDrawer(false);
  render();
  composer.focus();
}

async function ensureThread() {
  if (state.activeThreadId) return state.activeThreadId;
  const response = await api.rpc("thread/start");
  const threadId = extractThreadId(response.result);
  if (!threadId) throw new Error("Codex 未返回新会话 ID");
  state.activeThreadId = threadId;
  state.threads.unshift({ id: threadId, title: "新会话", updatedAt: new Date().toISOString(), raw: response.result });
  return threadId;
}

async function submitPrompt({ steer = false } = {}) {
  if (state.busy) return;
  const input = composer.inputItems();
  if (input.length === 0) {
    showToast("请输入消息或添加附件", "info");
    composer.focus();
    return;
  }
  if (steer && !state.activeTurnId) return;

  state.busy = true;
  render();
  try {
    const threadId = await ensureThread();
    const clientUserMessageId = crypto.randomUUID();
    state.entries = [...state.entries, {
      id: clientUserMessageId,
      kind: "user",
      threadId,
      text: composer.summary(),
    }];
    scheduleTimelineRender();

    const response = steer
      ? await api.rpc("turn/steer", { threadId, expectedTurnId: state.activeTurnId, input })
      : await api.rpc("turn/start", { threadId, input, clientUserMessageId });
    state.activeTurnId = extractTurnId(response.result) ?? state.activeTurnId;
    composer.clear();
    await loadThreads();
  } catch (error) {
    showToast(error.message);
  } finally {
    state.busy = false;
    render();
    composer.focus();
  }
}

async function interruptTurn() {
  if (!state.activeThreadId || !state.activeTurnId || state.busy) return;
  state.busy = true;
  render();
  try {
    await api.rpc("turn/interrupt", { threadId: state.activeThreadId, turnId: state.activeTurnId });
  } catch (error) {
    showToast(error.message);
  } finally {
    state.busy = false;
    render();
  }
}

async function respondToRequest(id, result) {
  try {
    await api.respond(id, result);
    state.pendingRequests.delete(String(id));
    render();
  } catch (error) {
    showToast(error.message);
    render();
  }
}

function handleNotification(message) {
  const update = notificationToUpdate(message);
  if (!update || (update.threadId && update.threadId !== state.activeThreadId)) return;
  state.entries = mergeNotification(state.entries, update);
  if (update.kind === "status") {
    if (update.status === "started") state.activeTurnId = update.turnId ?? state.activeTurnId;
    if (update.status === "completed" || update.status === "interrupted") {
      state.activeTurnId = null;
      const completedThread = state.activeThreadId;
      window.setTimeout(() => {
        if (state.activeThreadId === completedThread) refreshActiveThread({ quiet: true });
        loadThreads().catch((error) => showToast(error.message));
      }, 300);
    }
  }
  render();
}

function connectEvents() {
  closeEvents();
  closeEvents = openEventStream({
    open: () => setConnection(connectionStatus, "connected", "实时连接"),
    error: () => setConnection(connectionStatus, "disconnected", "重连中"),
    invalid: () => showToast("收到无法解析的实时事件"),
    event: (type, data) => {
      if (type === "codex.notification") handleNotification(data);
      if (type === "codex.request") {
        state.pendingRequests.set(String(data.id), data);
        render();
      }
      if (type === "codex.request.resolved") {
        state.pendingRequests.delete(String(data.id));
        render();
      }
      if (type === "gateway.status" && data.status === "disconnected") {
        setConnection(connectionStatus, "disconnected", "代理已断开");
      }
      if (type === "gateway.diagnostic" && data.message) showToast(data.message, "info");
    },
  });
}

function bindUi() {
  byId("drawer-toggle").addEventListener("click", () => setDrawer(true));
  byId("drawer-close").addEventListener("click", () => setDrawer(false));
  byId("drawer-scrim").addEventListener("click", () => setDrawer(false));
  byId("new-thread").addEventListener("click", startNewThread);
  byId("refresh-thread").addEventListener("click", () => refreshActiveThread());
  byId("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    submitPrompt();
  });
  byId("steer-turn").addEventListener("click", () => submitPrompt({ steer: true }));
  byId("interrupt-turn").addEventListener("click", interruptTurn);
  byId("thread-search").addEventListener("input", (event) => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => loadThreads(event.target.value.trim()).catch((error) => showToast(error.message)), 220);
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setDrawer(false);
  });
  window.addEventListener("beforeunload", () => closeEvents());
}

async function start() {
  bindUi();
  try {
    state.bootstrap = await api.bootstrap();
    setText(byId("workspace-label"), state.bootstrap.workspace?.name ?? "本地工作区");
    renderPreviews(byId("preview-list"), state.bootstrap.previews ?? []);
    setText(byId("preview-count"), state.bootstrap.previews?.length ?? 0);
    setConnection(connectionStatus, "connected", "已连接");
    await loadThreads();
    connectEvents();
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  } catch (error) {
    setConnection(connectionStatus, "disconnected", "连接失败");
    showToast(error.message);
    render();
  } finally {
    timeline.setAttribute("aria-busy", "false");
  }
}

start();
