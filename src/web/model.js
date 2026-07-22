const FALLBACK_THREAD_TITLE = "未命名会话";

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

function firstString(...values) {
  for (const value of values) {
    const result = nonEmptyString(value);
    if (result) return result;
  }
  return null;
}

export function extractThreads(result) {
  const values = Array.isArray(result?.data)
    ? result.data
    : Array.isArray(result?.threads)
      ? result.threads
      : [];

  return values
    .map((thread) => {
      const id = firstString(thread?.id, thread?.threadId);
      if (!id) return null;
      return {
        id,
        title: firstString(thread.name, thread.title, thread.preview, thread.snippet) ?? FALLBACK_THREAD_TITLE,
        updatedAt: firstString(thread.updatedAt, thread.updated_at, thread.createdAt, thread.created_at),
        archived: thread.archived === true,
        raw: thread,
      };
    })
    .filter(Boolean);
}

export function extractThreadId(result) {
  return firstString(result?.thread?.id, result?.thread?.threadId, result?.id, result?.threadId);
}

export function extractTurnId(result) {
  return firstString(result?.turn?.id, result?.turn?.turnId, result?.turnId);
}

export function extractFiles(result) {
  const values = Array.isArray(result)
    ? result
    : Array.isArray(result?.files)
      ? result.files
      : Array.isArray(result?.matches)
        ? result.matches
        : Array.isArray(result?.data)
          ? result.data
          : [];

  return values
    .map((file) => {
      const candidate = typeof file === "string" ? { path: file } : file;
      const filePath = firstString(candidate?.path, candidate?.filePath);
      if (!filePath || !(/^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith("/"))) return null;
      return {
        path: filePath,
        name: firstString(candidate.name, candidate.fileName) ?? filePath.split(/[\\/]/).at(-1),
      };
    })
    .filter(Boolean);
}

function itemText(item) {
  if (typeof item === "string") return item;
  if (Array.isArray(item)) return item.map(itemText).filter(Boolean).join("\n");
  if (!item || typeof item !== "object") return "";
  return firstString(item.text, item.message, item.output, item.delta, item.content?.text) ?? itemText(item.content);
}

export function itemToEntry(item, { threadId = null, turnId = null } = {}) {
  if (!item || typeof item !== "object") return null;
  const type = firstString(item.type, item.kind) ?? "item";
  const normalizedType = type.toLowerCase();
  const id = firstString(item.id, item.itemId) ?? `${type}:${turnId ?? "unknown"}`;
  const base = { id, threadId, turnId, raw: item };

  if (normalizedType.includes("plan")) return { ...base, kind: "plan", plan: item.plan ?? item.items ?? [] };
  if (normalizedType.includes("command")) return { ...base, kind: "command", text: itemText(item), command: item.command };
  if (normalizedType.includes("filechange") || normalizedType.includes("diff")) {
    return { ...base, kind: "diff", text: itemText(item), changes: item.changes };
  }
  if (normalizedType.includes("reasoning")) return { ...base, kind: "reasoning", text: itemText(item) };
  if (normalizedType.includes("user")) return { ...base, kind: "user", text: itemText(item) };
  if (normalizedType.includes("agent") || normalizedType.includes("assistant")) {
    return { ...base, kind: "assistant", text: itemText(item) };
  }
  return { ...base, kind: "event", title: type, text: itemText(item) };
}

export function entriesFromThread(result) {
  const thread = result?.thread && typeof result.thread === "object" ? result.thread : result;
  const threadId = extractThreadId(thread);
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const entries = [];

  for (const turn of turns) {
    const turnId = firstString(turn?.id, turn?.turnId);
    const items = Array.isArray(turn?.items) ? turn.items : [];
    if (items.length > 0) {
      for (const item of items) {
        const entry = itemToEntry(item, { threadId, turnId });
        if (entry) entries.push(entry);
      }
      continue;
    }

    if (Array.isArray(turn?.input) && turn.input.length > 0) {
      entries.push({
        id: `input:${turnId ?? entries.length}`,
        kind: "user",
        threadId,
        turnId,
        text: itemText(turn.input),
        raw: turn.input,
      });
    }
  }
  return entries;
}

export function notificationToUpdate(message) {
  if (!message || typeof message.method !== "string") return null;
  const params = message.params && typeof message.params === "object" ? message.params : {};
  const method = message.method.toLowerCase();
  const threadId = firstString(params.threadId, params.thread?.id);
  const turnId = firstString(params.turnId, params.turn?.id);
  const itemId = firstString(params.itemId, params.item?.id);

  if (method.includes("plan") && (Array.isArray(params.plan) || Array.isArray(params.items))) {
    return {
      kind: "plan",
      id: `plan:${threadId ?? turnId ?? "active"}`,
      threadId,
      plan: params.plan ?? params.items,
    };
  }
  if (method.endsWith("agentmessage/delta") || method.endsWith("assistantmessage/delta")) {
    return { kind: "assistant", id: itemId ?? `assistant:${turnId ?? "active"}`, threadId, append: itemText(params) };
  }
  if (method.includes("reasoning") && method.endsWith("delta")) {
    return { kind: "reasoning", id: itemId ?? `reasoning:${turnId ?? "active"}`, threadId, append: itemText(params) };
  }
  if (method.includes("commandexecution") && method.endsWith("delta")) {
    return { kind: "command", id: itemId ?? `command:${turnId ?? "active"}`, threadId, append: itemText(params) };
  }
  if ((method.includes("filechange") || method.includes("diff")) && method.endsWith("delta")) {
    return { kind: "diff", id: itemId ?? `diff:${turnId ?? "active"}`, threadId, append: itemText(params) };
  }
  if (params.item && (method.endsWith("item/completed") || method.endsWith("item/started"))) {
    return itemToEntry(params.item, { threadId, turnId });
  }
  if (method.endsWith("turn/started") || method.endsWith("turn/completed") || method.endsWith("turn/interrupted")) {
    return {
      kind: "status",
      id: `turn:${turnId ?? "active"}`,
      threadId,
      turnId,
      status: method.split("/").at(-1),
    };
  }
  return null;
}

export function mergeNotification(entries, update) {
  if (!update) return entries;
  const index = entries.findIndex((entry) => entry.id === update.id);
  if (index < 0) {
    return [...entries, update.append === undefined ? update : { ...update, text: update.append }];
  }

  const next = entries.slice();
  const previous = next[index];
  next[index] = update.append === undefined
    ? { ...previous, ...update }
    : { ...previous, ...update, text: `${previous.text ?? ""}${update.append}` };
  return next;
}

export function safeLinks(text) {
  if (typeof text !== "string") return [];
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  return [...new Set(matches.map((value) => value.replace(/[),.;!?]+$/, "")))];
}
