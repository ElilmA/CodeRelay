import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";

import { CodexRpcError, JsonLineRpcClient } from "../src/server/codex-client.js";

function harness() {
  const serverOutput = new PassThrough();
  const serverInput = new PassThrough();
  const diagnostics = new PassThrough();
  const client = new JsonLineRpcClient({
    readable: serverOutput,
    writable: serverInput,
    diagnostics,
    requestTimeoutMs: 1000,
  });
  return { client, serverOutput, serverInput, diagnostics };
}

async function readJsonLine(stream) {
  let buffer = "";
  for await (const chunk of stream) {
    buffer += chunk.toString("utf8");
    const newline = buffer.indexOf("\n");
    if (newline >= 0) return JSON.parse(buffer.slice(0, newline));
  }
  throw new Error("stream ended before a JSON line arrived");
}

test("correlates client requests with app-server responses", async () => {
  const { client, serverOutput, serverInput } = harness();
  const outgoing = readJsonLine(serverInput);
  const response = client.request("thread/list", { limit: 10 });

  const request = await outgoing;
  assert.equal(request.method, "thread/list");
  assert.deepEqual(request.params, { limit: 10 });
  assert.equal(typeof request.id, "number");

  serverOutput.write(`${JSON.stringify({ id: request.id, result: { data: [] } })}\n`);
  assert.deepEqual(await response, { data: [] });
  client.close();
});

test("turns app-server errors into typed RPC errors", async () => {
  const { client, serverOutput, serverInput } = harness();
  const outgoing = readJsonLine(serverInput);
  const response = client.request("thread/read", { threadId: "missing" });
  const request = await outgoing;

  serverOutput.write(
    `${JSON.stringify({ id: request.id, error: { code: -32000, message: "thread not found", data: { kind: "missing" } } })}\n`,
  );

  await assert.rejects(
    response,
    (error) =>
      error instanceof CodexRpcError &&
      error.rpcCode === -32000 &&
      error.message === "thread not found",
  );
  client.close();
});

test("emits notifications and server-initiated approval requests", async () => {
  const { client, serverOutput, serverInput } = harness();
  const notifications = [];
  const requests = [];
  client.on("notification", (message) => notifications.push(message));
  client.on("request", (message) => requests.push(message));

  serverOutput.write(`${JSON.stringify({ method: "turn/plan/updated", params: { turnId: "t1", plan: [] } })}\n`);
  serverOutput.write(
    `${JSON.stringify({ id: "approval-1", method: "item/commandExecution/requestApproval", params: { command: "npm test" } })}\n`,
  );

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications[0].method, "turn/plan/updated");
  assert.equal(requests[0].id, "approval-1");

  const outgoing = readJsonLine(serverInput);
  client.respond("approval-1", { decision: "decline" });
  assert.deepEqual(await outgoing, { id: "approval-1", result: { decision: "decline" } });
  assert.throws(() => client.respond("approval-1", { decision: "accept" }), /not pending/);
  client.close();
});

test("redacts long token-like strings from diagnostics", async () => {
  const { client, diagnostics } = harness();
  const lines = [];
  client.on("diagnostic", (line) => lines.push(line));

  diagnostics.write("Authorization failed for sk-abcdefghijklmnopqrstuvwxyz1234567890\n");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes("abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(lines[0].includes("[REDACTED]"), true);
  client.close();
});

test("rejects pending requests when the transport closes", async () => {
  const { client, serverOutput } = harness();
  const response = client.request("thread/list", {});
  serverOutput.end();

  await assert.rejects(response, /transport closed/);
});

