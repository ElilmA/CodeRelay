import { extractFiles } from "./model.js";
import { byId, clear, createElement, setText } from "./ui.js";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`));
    reader.onload = () => {
      const value = String(reader.result ?? "");
      const comma = value.indexOf(",");
      if (comma < 0) reject(new Error(`图片编码失败：${file.name}`));
      else resolve(value.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function attachmentLabel(attachment) {
  return attachment.type === "mention" ? `@ ${attachment.name}` : `▧ ${attachment.name}`;
}

export function createComposer({ api, onError }) {
  const attachments = [];
  const tray = byId("attachment-tray");
  const prompt = byId("prompt-input");
  const fileDialog = byId("file-dialog");
  const fileSearch = byId("file-search");
  const fileResults = byId("file-results");
  const imageInput = byId("image-input");
  let searchTimer;

  function renderAttachments() {
    clear(tray);
    attachments.forEach((attachment, index) => {
      const chip = createElement("span", { className: `attachment-chip ${attachment.type}` });
      chip.append(createElement("span", { text: attachmentLabel(attachment) }));
      const remove = createElement("button", { text: "×", attributes: { type: "button", "aria-label": `移除 ${attachment.name}` } });
      remove.addEventListener("click", () => {
        attachments.splice(index, 1);
        renderAttachments();
      });
      chip.append(remove);
      tray.append(chip);
    });
  }

  function addAttachment(attachment) {
    if (attachments.some((item) => item.type === attachment.type && item.path === attachment.path)) return;
    attachments.push(attachment);
    renderAttachments();
  }

  async function searchFiles() {
    setText(fileResults, "正在搜索…");
    try {
      const result = await api.files(fileSearch.value.trim());
      const files = extractFiles(result);
      clear(fileResults);
      if (files.length === 0) {
        fileResults.append(createElement("li", { className: "list-empty", text: "没有匹配文件" }));
        return;
      }
      for (const file of files.slice(0, 50)) {
        const item = createElement("li");
        const button = createElement("button", { className: "file-result", attributes: { type: "button" } });
        button.append(createElement("strong", { text: file.name }), createElement("small", { text: file.path }));
        button.addEventListener("click", () => {
          addAttachment({ type: "mention", name: file.name, path: file.path });
          fileDialog.close();
          prompt.focus();
        });
        item.append(button);
        fileResults.append(item);
      }
    } catch (error) {
      setText(fileResults, error.message);
    }
  }

  byId("mention-file").addEventListener("click", () => {
    fileDialog.showModal();
    fileSearch.focus();
    searchFiles();
  });
  fileSearch.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(searchFiles, 180);
  });
  byId("attach-image").addEventListener("click", () => imageInput.click());
  imageInput.addEventListener("change", async () => {
    const files = [...imageInput.files];
    imageInput.value = "";
    for (const file of files) {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        onError(new Error(`不支持的图片类型：${file.name}`));
        continue;
      }
      try {
        const dataBase64 = await fileToBase64(file);
        const result = await api.upload({ filename: file.name, mimeType: file.type, dataBase64 });
        addAttachment({ type: "localImage", name: result.upload.name, path: result.upload.path });
      } catch (error) {
        onError(error);
      }
    }
    prompt.focus();
  });

  prompt.addEventListener("input", () => {
    prompt.style.height = "auto";
    prompt.style.height = `${Math.min(prompt.scrollHeight, 144)}px`;
  });
  prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      byId("composer").requestSubmit();
    }
  });

  return {
    inputItems() {
      const items = [];
      const text = prompt.value.trim();
      if (text) items.push({ type: "text", text });
      items.push(...attachments.map(({ type, name, path }) => type === "mention" ? { type, name, path } : { type, path }));
      return items;
    },
    summary() {
      const labels = [];
      if (prompt.value.trim()) labels.push(prompt.value.trim());
      labels.push(...attachments.map(attachmentLabel));
      return labels.join("\n");
    },
    clear() {
      prompt.value = "";
      prompt.style.height = "auto";
      attachments.splice(0);
      renderAttachments();
    },
    focus: () => prompt.focus(),
  };
}
