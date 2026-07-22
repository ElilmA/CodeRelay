import { appendLinkedText, clear, createElement } from "./ui.js";

function approvalHeader(title, subtitle) {
  const header = createElement("div", { className: "approval-heading" });
  const copy = createElement("div");
  copy.append(createElement("span", { className: "eyebrow", text: "APPROVAL REQUIRED" }), createElement("h3", { text: title }));
  if (subtitle) {
    const description = createElement("p", { className: "approval-description" });
    appendLinkedText(description, subtitle);
    copy.append(description);
  }
  header.append(copy, createElement("span", { className: "approval-lock", text: "◈", attributes: { "aria-hidden": "true" } }));
  return header;
}

function decisionActions(message, onRespond) {
  const actions = createElement("div", { className: "approval-actions" });
  for (const [decision, label, className] of [
    ["decline", "拒绝", "danger-button"],
    ["cancel", "取消任务", "secondary-button"],
    ["accept", "仅本次允许", "primary-button"],
  ]) {
    const button = createElement("button", { className, text: label, attributes: { type: "button" } });
    button.addEventListener("click", async () => {
      actions.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      await onRespond(message.id, { decision });
    });
    actions.append(button);
  }
  return actions;
}

function commandApproval(message, onRespond) {
  const params = message.params ?? {};
  const card = createElement("article", { className: "approval-card command-approval" });
  card.append(approvalHeader("运行本地命令", params.reason ?? params.rationale));
  const command = Array.isArray(params.command) ? params.command.join(" ") : params.command ?? "命令详情未提供";
  card.append(createElement("pre", { className: "approval-code", text: String(command) }));
  if (params.cwd) card.append(createElement("p", { className: "approval-meta", text: `目录：${params.cwd}` }));
  card.append(decisionActions(message, onRespond));
  return card;
}

function fileApproval(message, onRespond) {
  const params = message.params ?? {};
  const card = createElement("article", { className: "approval-card file-approval" });
  card.append(approvalHeader("写入工作区文件", params.reason ?? params.rationale));
  const changes = Array.isArray(params.changes) ? params.changes : [];
  if (changes.length === 0) {
    card.append(createElement("p", { className: "approval-description", text: "Codex 请求应用文件变更。请确认当前任务上下文后再允许。" }));
  }
  for (const change of changes.slice(0, 8)) {
    const section = createElement("section", { className: "approval-change" });
    section.append(
      createElement("h3", { text: change?.path ?? change?.filePath ?? "文件" }),
      createElement("pre", { text: change?.diff ?? change?.patch ?? change?.text ?? "变更差异未提供" }),
    );
    card.append(section);
  }
  card.append(decisionActions(message, onRespond));
  return card;
}

function questionField(question) {
  const id = String(question?.id ?? question?.questionId ?? crypto.randomUUID());
  const fieldset = createElement("fieldset", { className: "question-field", attributes: { "data-question-id": id } });
  fieldset.append(createElement("legend", { text: question?.question ?? question?.header ?? id }));
  if (question?.header && question.header !== question.question) {
    fieldset.append(createElement("p", { className: "approval-description", text: question.header }));
  }
  const options = Array.isArray(question?.options) ? question.options : [];
  if (options.length > 0) {
    for (const option of options) {
      const value = typeof option === "string" ? option : option?.label ?? option?.value;
      if (typeof value !== "string") continue;
      const label = createElement("label", { className: "choice-row" });
      const input = createElement("input", { attributes: { type: "radio", name: `question:${id}`, value, required: "" } });
      const copy = createElement("span");
      copy.append(createElement("strong", { text: value }));
      if (option?.description) copy.append(createElement("small", { text: option.description }));
      label.append(input, copy);
      fieldset.append(label);
    }
  } else {
    fieldset.append(createElement("textarea", { attributes: { name: `question:${id}`, rows: "3", maxlength: "2000", required: "", placeholder: "输入回答" } }));
  }
  return fieldset;
}

function userInputApproval(message, onRespond) {
  const card = createElement("article", { className: "approval-card input-approval" });
  card.append(approvalHeader("Codex 需要你的选择", message.params?.reason));
  const form = createElement("form", { className: "approval-form" });
  const questions = Array.isArray(message.params?.questions) ? message.params.questions : [];
  for (const question of questions) form.append(questionField(question));
  if (questions.length === 0) {
    form.append(questionField({ id: "answer", question: message.params?.question ?? "请输入回答" }));
  }
  const actions = createElement("div", { className: "approval-actions" });
  actions.append(createElement("button", { className: "primary-button", text: "提交回答", attributes: { type: "submit" } }));
  form.append(actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const answers = {};
    for (const fieldset of form.querySelectorAll("[data-question-id]")) {
      const id = fieldset.getAttribute("data-question-id");
      const answer = data.get(`question:${id}`);
      if (typeof answer === "string") answers[id] = { answers: [answer] };
    }
    form.querySelectorAll("button, input, textarea").forEach((item) => { item.disabled = true; });
    await onRespond(message.id, { answers });
  });
  card.append(form);
  return card;
}

function mcpApproval(message, onRespond) {
  const params = message.params ?? {};
  const schema = params.requestedSchema ?? params.schema ?? {};
  const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const card = createElement("article", { className: "approval-card input-approval" });
  card.append(approvalHeader("外部工具需要输入", params.message ?? params.prompt));
  const form = createElement("form", { className: "approval-form" });
  for (const [name, property] of Object.entries(properties)) {
    const label = createElement("label", { className: "schema-field" });
    label.append(createElement("span", { text: property?.title ?? name }));
    const type = property?.type === "number" || property?.type === "integer" ? "number" : "text";
    label.append(createElement("input", { attributes: { name, type, maxlength: "2000", required: required.has(name) ? "" : null } }));
    form.append(label);
  }
  const actions = createElement("div", { className: "approval-actions" });
  for (const [action, label, className] of [["decline", "拒绝", "danger-button"], ["cancel", "取消", "secondary-button"]]) {
    const button = createElement("button", { className, text: label, attributes: { type: "button" } });
    button.addEventListener("click", () => onRespond(message.id, { action }));
    actions.append(button);
  }
  actions.append(createElement("button", { className: "primary-button", text: "允许并提交", attributes: { type: "submit" } }));
  form.append(actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const content = {};
    for (const [name, property] of Object.entries(properties)) {
      const value = data.get(name);
      if (typeof value !== "string" || (!value && !required.has(name))) continue;
      content[name] = property?.type === "number" || property?.type === "integer" ? Number(value) : value;
    }
    await onRespond(message.id, { action: "accept", content });
  });
  card.append(form);
  return card;
}

export function renderApprovals(container, messages, onRespond) {
  clear(container);
  for (const message of messages) {
    const card = message.method === "item/commandExecution/requestApproval" ? commandApproval(message, onRespond)
      : message.method === "item/fileChange/requestApproval" ? fileApproval(message, onRespond)
        : message.method === "item/tool/requestUserInput" ? userInputApproval(message, onRespond)
          : mcpApproval(message, onRespond);
    container.append(card);
  }
}
