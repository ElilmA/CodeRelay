import { appendLinkedText, clear, createElement } from "./ui.js";

function textBlock(text, className = "entry-text") {
  const block = createElement("div", { className });
  appendLinkedText(block, text ?? "");
  return block;
}

function planCard(entry) {
  const card = createElement("article", { className: "entry-card plan-card" });
  card.append(createElement("h3", { text: "执行计划" }));
  const list = createElement("ol", { className: "plan-list" });
  const plan = Array.isArray(entry.plan) ? entry.plan : [];
  for (const item of plan) {
    const status = typeof item?.status === "string" ? item.status : "pending";
    const row = createElement("li", { className: `plan-step ${status}` });
    row.append(
      createElement("span", { className: "plan-indicator", text: status === "completed" ? "✓" : status === "in_progress" ? "→" : "·" }),
      createElement("span", { text: item?.step ?? item?.text ?? String(item) }),
    );
    list.append(row);
  }
  if (plan.length === 0) list.append(createElement("li", { className: "list-empty", text: "计划尚未提供步骤" }));
  card.append(list);
  return card;
}

function commandCard(entry) {
  const card = createElement("article", { className: "entry-card tool-card command-card" });
  card.append(createElement("div", { className: "card-label", text: "COMMAND" }));
  if (entry.command) {
    const command = Array.isArray(entry.command) ? entry.command.join(" ") : String(entry.command);
    card.append(createElement("code", { className: "command-line", text: `$ ${command}` }));
  }
  card.append(textBlock(entry.text || "等待命令输出…", "tool-output"));
  return card;
}

function diffCard(entry) {
  const card = createElement("article", { className: "entry-card tool-card diff-card" });
  card.append(createElement("div", { className: "card-label", text: "FILE CHANGE" }));
  if (Array.isArray(entry.changes) && entry.changes.length > 0) {
    for (const change of entry.changes) {
      const section = createElement("section", { className: "diff-file" });
      section.append(createElement("h3", { text: change?.path ?? change?.filePath ?? "文件变更" }));
      section.append(createElement("pre", { text: change?.diff ?? change?.patch ?? change?.text ?? "变更详情由 Codex 返回" }));
      card.append(section);
    }
  } else {
    card.append(createElement("pre", { text: entry.text || "等待差异内容…" }));
  }
  return card;
}

function reasoningCard(entry) {
  const details = createElement("details", { className: "entry-card reasoning-card" });
  details.append(createElement("summary", { text: "推理摘要" }), textBlock(entry.text || "正在思考…"));
  return details;
}

function messageCard(entry) {
  const card = createElement("article", { className: `message ${entry.kind}` });
  card.append(createElement("div", { className: "message-role", text: entry.kind === "user" ? "YOU" : "CODEX" }));
  card.append(textBlock(entry.text));
  return card;
}

function statusRow(entry) {
  const labels = { started: "任务开始", completed: "任务完成", interrupted: "任务已停止" };
  return createElement("div", { className: `turn-status ${entry.status}`, text: labels[entry.status] ?? entry.status ?? "状态更新" });
}

function eventCard(entry) {
  const card = createElement("article", { className: "entry-card event-card" });
  card.append(createElement("div", { className: "card-label", text: entry.title ?? "EVENT" }));
  if (entry.text) card.append(textBlock(entry.text));
  return card;
}

export function renderTimeline(container, entries) {
  const pinnedToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
  clear(container);
  if (entries.length === 0) {
    const empty = createElement("div", { className: "empty-state" });
    empty.append(
      createElement("span", { className: "empty-glyph", text: "⌁", attributes: { "aria-hidden": "true" } }),
      createElement("h2", { text: "从手机继续本地 Codex" }),
      createElement("p", { text: "发送任务、引用项目文件、附加图片，并在这里审核命令、计划和代码变更。" }),
    );
    container.append(empty);
    return;
  }

  const list = createElement("div", { className: "entry-list" });
  for (const entry of entries) {
    const node = entry.kind === "plan" ? planCard(entry)
      : entry.kind === "command" ? commandCard(entry)
        : entry.kind === "diff" ? diffCard(entry)
          : entry.kind === "reasoning" ? reasoningCard(entry)
            : entry.kind === "user" || entry.kind === "assistant" ? messageCard(entry)
              : entry.kind === "status" ? statusRow(entry)
                : eventCard(entry);
    list.append(node);
  }
  container.append(list);
  if (pinnedToBottom) container.scrollTop = container.scrollHeight;
}
