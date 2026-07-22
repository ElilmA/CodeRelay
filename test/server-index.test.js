import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";

import { AccessJwtVerifier } from "../src/server/access-auth.js";
import { createAccessVerifier, startCodeRelay } from "../src/server/index.js";

class FakeCodexClient extends EventEmitter {
  constructor() {
    super();
    this.closed = false;
    this.stopped = 0;
    this.initializeResult = { platformFamily: "windows", platformOs: "windows" };
  }

  async request(method) {
    return method === "thread/list" ? { data: [] } : {};
  }

  respond() {}

  stop() {
    this.stopped += 1;
    this.closed = true;
  }
}

function config(overrides = {}) {
  return {
    host: "127.0.0.1",
    port: 0,
    workspace: process.cwd(),
    webRoot: path.resolve("src/web"),
    uploadDirectory: path.resolve(".coderelay-test-index", "uploads"),
    maxUploadBytes: 1024 * 1024,
    devAuthBypass: true,
    access: { issuer: null, audience: null, allowedEmail: null },
    previewSuffix: null,
    previewPorts: new Set(),
    ...overrides,
  };
}

test("development auth bypass does not create a Cloudflare verifier", () => {
  assert.equal(createAccessVerifier(config()), null);
});

test("production config creates the origin-side Cloudflare Access verifier", () => {
  const verifier = createAccessVerifier(config({
    devAuthBypass: false,
    access: {
      issuer: "https://team.cloudflareaccess.com",
      audience: "audience-1",
      allowedEmail: "owner@example.com",
    },
  }));
  assert.equal(verifier instanceof AccessJwtVerifier, true);
});

test("starts the HTTP gateway after Codex initialization and stops both cleanly", async (t) => {
  const codexClient = new FakeCodexClient();
  const runtime = await startCodeRelay({
    config: config(),
    startCodexClientImpl: async ({ cwd }) => {
      assert.equal(cwd, process.cwd());
      return codexClient;
    },
    logger: { info() {}, error() {} },
  });
  t.after(() => runtime.stop());

  const address = runtime.server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);

  await runtime.stop();
  await runtime.stop();
  assert.equal(codexClient.stopped, 1);
  assert.equal(runtime.server.listening, false);
});
