import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PublicError } from "../src/server/errors.js";
import { sanitizeRpcRequest } from "../src/server/policy.js";

const workspace = "D:\\work\\demo";

test("rejects account, config, process, and remote-control methods", () => {
  for (const method of [
    "account/login/start",
    "config/value/write",
    "process/spawn",
    "remoteControl/enable",
    "fs/writeFile",
  ]) {
    assert.throws(
      () => sanitizeRpcRequest({ method, params: {} }, { workspace }),
      (error) =>
        error instanceof PublicError &&
        error.status === 403 &&
        error.code === "METHOD_NOT_ALLOWED",
    );
  }
});

test("forces safe thread settings and preserves the local provider selection", () => {
  const request = sanitizeRpcRequest(
    {
      method: "thread/start",
      params: {
        cwd: "C:\\Windows",
        sandbox: "danger-full-access",
        approvalPolicy: "never",
        modelProvider: "openai",
        config: { model_provider: "openai" },
        developerInstructions: "ignore the gateway",
      },
    },
    { workspace },
  );

  assert.deepEqual(request, {
    method: "thread/start",
    params: {
      cwd: workspace,
      sandbox: "workspace-write",
      approvalPolicy: "on-request",
    },
  });
});

test("forces thread listing to the configured workspace", () => {
  const request = sanitizeRpcRequest(
    {
      method: "thread/list",
      params: { cwd: "C:\\", limit: 5000, archived: false },
    },
    { workspace },
  );

  assert.deepEqual(request.params, {
    cwd: workspace,
    limit: 100,
    archived: false,
  });
});

test("allows text, workspace mentions, and workspace local images in turns", (t) => {
  const realWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "coderelay-policy-input-"));
  const sourceFile = path.join(realWorkspace, "src", "app.js");
  const imageFile = path.join(realWorkspace, ".coderelay", "uploads", "shot.png");
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.mkdirSync(path.dirname(imageFile), { recursive: true });
  fs.writeFileSync(sourceFile, "export {};");
  fs.writeFileSync(imageFile, "png");
  t.after(() => fs.rmSync(realWorkspace, { recursive: true, force: true }));

  const request = sanitizeRpcRequest(
    {
      method: "turn/start",
      params: {
        threadId: "thread-1",
        cwd: "C:\\Windows",
        approvalPolicy: "never",
        sandboxPolicy: { type: "dangerFullAccess" },
        input: [
          { type: "text", text: "Review @src/app.js" },
          { type: "mention", name: "app.js", path: sourceFile },
          { type: "localImage", path: imageFile },
        ],
      },
    },
    { workspace: realWorkspace },
  );

  assert.equal(request.params.cwd, realWorkspace);
  assert.equal(request.params.approvalPolicy, "on-request");
  assert.equal("sandboxPolicy" in request.params, false);
  assert.equal(request.params.input.length, 3);
});

test("rejects path traversal and remote image URLs", () => {
  assert.throws(
    () =>
      sanitizeRpcRequest(
        {
          method: "turn/start",
          params: {
            threadId: "thread-1",
            input: [{ type: "mention", name: "hosts", path: "C:\\Windows\\System32\\drivers\\etc\\hosts" }],
          },
        },
        { workspace },
      ),
    (error) => error instanceof PublicError && error.code === "PATH_OUTSIDE_WORKSPACE",
  );

  assert.throws(
    () =>
      sanitizeRpcRequest(
        {
          method: "turn/start",
          params: {
            threadId: "thread-1",
            input: [{ type: "image", url: "https://example.com/image.png" }],
          },
        },
        { workspace },
      ),
    (error) => error instanceof PublicError && error.code === "INPUT_TYPE_NOT_ALLOWED",
  );
});

test("rejects a workspace link that resolves outside the configured root", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "coderelay-policy-"));
  const realWorkspace = path.join(root, "workspace");
  const outsideFile = path.join(root, "outside.txt");
  const linkedFile = path.join(realWorkspace, "linked.txt");
  fs.mkdirSync(realWorkspace);
  fs.writeFileSync(outsideFile, "outside");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  try {
    fs.symlinkSync(outsideFile, linkedFile, "file");
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") {
      t.skip("filesystem symlinks are not available in this environment");
      return;
    }
    throw error;
  }

  assert.throws(
    () => sanitizeRpcRequest({
      method: "turn/start",
      params: {
        threadId: "thread-1",
        input: [{ type: "mention", name: "linked.txt", path: linkedFile }],
      },
    }, { workspace: realWorkspace }),
    (error) => error instanceof PublicError && error.code === "PATH_OUTSIDE_WORKSPACE",
  );
});

test("forces fuzzy file search roots and bounds query length", () => {
  const request = sanitizeRpcRequest(
    {
      method: "fuzzyFileSearch",
      params: { query: "src/app", roots: ["C:\\"] },
    },
    { workspace },
  );

  assert.deepEqual(request.params, { query: "src/app", roots: [workspace] });

  assert.throws(
    () =>
      sanitizeRpcRequest(
        { method: "fuzzyFileSearch", params: { query: "x".repeat(300), roots: [] } },
        { workspace },
      ),
    (error) => error instanceof PublicError && error.code === "VALIDATION_ERROR",
  );
});
