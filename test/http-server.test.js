import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import path from "node:path";
import test from "node:test";

import { createCodeRelayServer } from "../src/server/app.js";

class FakeCodexClient extends EventEmitter {
  constructor() {
    super();
    this.calls = [];
    this.responses = [];
    this.initializeResult = { platformFamily: "windows", platformOs: "windows" };
  }

  async request(method, params) {
    this.calls.push({ method, params });
    if (method === "fuzzyFileSearch") {
      return { files: [{ root: process.cwd(), path: path.join("src", "server", "app.js"), file_name: "app.js" }] };
    }
    return { echoedMethod: method, params };
  }

  respond(id, result, error) {
    this.responses.push({ id, result, error });
  }
}

async function startHarness(t, configOverrides = {}) {
  const codexClient = new FakeCodexClient();
  const config = {
    host: "127.0.0.1",
    port: 0,
    workspace: process.cwd(),
    webRoot: path.resolve("src/web"),
    uploadDirectory: path.resolve(".coderelay-test-http", "uploads"),
    maxUploadBytes: 1024 * 1024,
    devAuthBypass: true,
    access: { issuer: null, audience: null, allowedEmail: null },
    controlHost: null,
    previewSuffix: "preview.example.com",
    previewPorts: new Set([5173]),
    ...configOverrides,
  };
  const server = createCodeRelayServer({ config, codexClient, verifier: null });
  await new Promise((resolve) => server.listen(0, config.host, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return { codexClient, baseUrl: `http://127.0.0.1:${address.port}` };
}

function getWithHost(baseUrl, host) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        hostname: url.hostname,
        port: url.port,
        path: "/",
        headers: { host },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.on("error", reject);
  });
}

test("routes an explicit control host separately from root-suffix preview hosts", async (t) => {
  const { baseUrl } = await startHarness(t, {
    controlHost: "coderelay.example.com",
    previewSuffix: "example.com",
  });

  const controlResponse = await getWithHost(baseUrl, "coderelay.example.com");
  assert.equal(controlResponse.status, 200);
  assert.match(controlResponse.body, /id="composer"/);

  const unknownResponse = await getWithHost(baseUrl, "admin.example.com");
  assert.equal(unknownResponse.status, 403);
  assert.equal(JSON.parse(unknownResponse.body).error.code, "HOST_NOT_ALLOWED");

  const disallowedPreviewResponse = await getWithHost(baseUrl, "p9999.example.com");
  assert.equal(disallowedPreviewResponse.status, 403);
  assert.equal(JSON.parse(disallowedPreviewResponse.body).error.code, "PREVIEW_NOT_ALLOWED");
});

test("health is available without exposing workspace state", async (t) => {
  const { baseUrl } = await startHarness(t);
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "coderelay" });
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("loopback health remains available when an explicit control host is configured", async (t) => {
  const { baseUrl } = await startHarness(t, { controlHost: "coderelay.example.com" });
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "coderelay" });
});

test("bootstrap exposes authenticated mobile configuration", async (t) => {
  const { baseUrl } = await startHarness(t);
  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.workspace.path, process.cwd());
  assert.equal(body.workspace.name, path.basename(process.cwd()));
  assert.deepEqual(body.previews, [{ port: 5173, url: "https://p5173.preview.example.com" }]);
  assert.equal(body.actor.email, "local-development");
});

test("serves the installable PWA shell and module assets with security headers", async (t) => {
  const { baseUrl } = await startHarness(t);
  const page = await fetch(`${baseUrl}/`);

  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  const html = await page.text();
  assert.match(html, /id="composer"/);
  assert.match(html, /rel="manifest"/);

  for (const asset of [
    "app.js",
    "api.js",
    "approval-ui.js",
    "composer.js",
    "model.js",
    "timeline.js",
    "ui.js",
    "styles.css",
    "manifest.webmanifest",
    "sw.js",
    "icon.svg",
  ]) {
    const response = await fetch(`${baseUrl}/${asset}`);
    assert.equal(response.status, 200, asset);
    assert.notEqual(response.headers.get("content-type"), null, asset);
  }
});

test("RPC endpoint rejects dangerous methods before reaching Codex", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  const response = await fetch(`${baseUrl}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method: "process/spawn", params: { command: "whoami" } }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "METHOD_NOT_ALLOWED");
  assert.equal(codexClient.calls.length, 0);
});

test("RPC endpoint applies safe settings before forwarding", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  const response = await fetch(`${baseUrl}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      method: "thread/start",
      params: { cwd: "C:\\Windows", sandbox: "danger-full-access", approvalPolicy: "never" },
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(codexClient.calls[0], {
    method: "thread/start",
    params: { cwd: process.cwd(), sandbox: "workspace-write", approvalPolicy: "on-request" },
  });
});

test("file search uses the app-server fuzzy search inside the configured workspace", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  const response = await fetch(`${baseUrl}/api/files?q=app`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    files: [{ path: path.join(process.cwd(), "src", "server", "app.js"), name: "app.js" }],
  });
  assert.deepEqual(codexClient.calls.at(-1), {
    method: "fuzzyFileSearch",
    params: { query: "app", roots: [process.cwd()] },
  });
});

test("file search rejects oversized queries before reaching Codex", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  const response = await fetch(`${baseUrl}/api/files?q=${"x".repeat(257)}`);

  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "VALIDATION_ERROR");
  assert.equal(codexClient.calls.length, 0);
});

test("SSE forwards Codex notifications and reconnect ids", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();

  codexClient.emit("notification", {
    method: "turn/plan/updated",
    params: { threadId: "thread-1", turnId: "turn-1", plan: [] },
  });

  let text = "";
  while (!text.includes("turn/plan/updated")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += Buffer.from(value).toString("utf8");
  }
  assert.match(text, /id: \d+/);
  assert.match(text, /event: codex\.notification/);
  assert.match(text, /turn\/plan\/updated/);
  await reader.cancel();
});

test("approval endpoint validates and returns a pending response to app-server", async (t) => {
  const { baseUrl, codexClient } = await startHarness(t);
  codexClient.emit("request", {
    id: "approval-1",
    method: "item/commandExecution/requestApproval",
    params: { threadId: "thread-1", turnId: "turn-1", command: "npm test" },
  });

  const response = await fetch(`${baseUrl}/api/rpc/respond`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "approval-1", result: { decision: "accept" } }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(codexClient.responses, [
    { id: "approval-1", result: { decision: "accept" }, error: undefined },
  ]);

  const repeated = await fetch(`${baseUrl}/api/rpc/respond`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "approval-1", result: { decision: "decline" } }),
  });
  assert.equal(repeated.status, 404);
  assert.equal((await repeated.json()).error.code, "SERVER_REQUEST_NOT_FOUND");
});
