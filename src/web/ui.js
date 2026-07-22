export function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing UI element: ${id}`);
  return element;
}

export function setText(element, value) {
  element.textContent = value == null ? "" : String(value);
}

export function clear(element) {
  element.replaceChildren();
}

export function createElement(tag, { className, text, attributes = {} } = {}) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) setText(element, text);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) element.setAttribute(name, String(value));
  }
  return element;
}

export function appendLinkedText(container, text) {
  const value = text == null ? "" : String(text);
  const pattern = /https?:\/\/[^\s<>"']+/gi;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const raw = match[0];
    const urlText = raw.replace(/[),.;!?]+$/, "");
    container.append(document.createTextNode(value.slice(cursor, match.index)));
    try {
      const url = new URL(urlText);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported URL");
      const link = createElement("a", { text: urlText, attributes: { href: url.href, target: "_blank", rel: "noopener noreferrer" } });
      container.append(link, document.createTextNode(raw.slice(urlText.length)));
    } catch {
      container.append(document.createTextNode(raw));
    }
    cursor = match.index + raw.length;
  }
  container.append(document.createTextNode(value.slice(cursor)));
}

export function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function setConnection(element, status, label) {
  element.classList.toggle("connected", status === "connected");
  element.classList.toggle("disconnected", status === "disconnected");
  setText(element.lastElementChild, label);
}

export function setDrawer(open) {
  document.body.classList.toggle("drawer-open", open);
  byId("drawer-toggle").setAttribute("aria-expanded", String(open));
}

export function renderThreads(container, threads, activeThreadId, onOpen) {
  clear(container);
  if (threads.length === 0) {
    container.append(createElement("li", { className: "list-empty", text: "还没有历史会话" }));
    return;
  }
  for (const thread of threads) {
    const item = createElement("li");
    const button = createElement("button", {
      className: `thread-button${thread.id === activeThreadId ? " active" : ""}`,
      attributes: { type: "button" },
    });
    button.append(
      createElement("span", { text: thread.title }),
      createElement("small", { text: formatDate(thread.updatedAt) || thread.id.slice(0, 12) }),
    );
    button.addEventListener("click", () => onOpen(thread));
    item.append(button);
    container.append(item);
  }
}

export function renderPreviews(container, previews) {
  clear(container);
  for (const preview of previews) {
    const item = createElement("li");
    const link = createElement("a", {
      className: "preview-link",
      attributes: { href: preview.url, target: "_blank", rel: "noopener noreferrer" },
    });
    link.append(createElement("span", { text: `:${preview.port}` }), createElement("span", { text: "打开 ↗" }));
    item.append(link);
    container.append(item);
  }
}

export function showToast(message, tone = "error") {
  const region = byId("toast-region");
  const toast = createElement("div", { className: `toast ${tone}`, text: message, attributes: { role: "alert" } });
  region.append(toast);
  window.setTimeout(() => toast.remove(), 5000);
}
