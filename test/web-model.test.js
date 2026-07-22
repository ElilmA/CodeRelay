import assert from "node:assert/strict";
import test from "node:test";

import {
  entriesFromThread,
  extractFiles,
  extractThreadId,
  extractThreads,
  extractTurnId,
  mergeNotification,
  notificationToUpdate,
  safeLinks,
} from "../src/web/model.js";

test("extracts thread list records from the app-server envelope", () => {
  const threads = extractThreads({
    data: [
      { id: "thread-1", name: "Fix login", updatedAt: "2026-07-22T00:00:00Z" },
      { threadId: "thread-2", title: "Ship PWA" },
    ],
  });

  assert.deepEqual(threads.map(({ id, title }) => ({ id, title })), [
    { id: "thread-1", title: "Fix login" },
    { id: "thread-2", title: "Ship PWA" },
  ]);
});

test("extracts ids from common thread-start response envelopes", () => {
  assert.equal(extractThreadId({ thread: { id: "thread-1" } }), "thread-1");
  assert.equal(extractThreadId({ id: "thread-2" }), "thread-2");
  assert.equal(extractThreadId({ threadId: "thread-3" }), "thread-3");
  assert.equal(extractThreadId({}), null);
});

test("normalizes fuzzy file search results without accepting entries without absolute paths", () => {
  assert.deepEqual(
    extractFiles({ files: [
      { path: "D:\\repo\\src\\app.js", name: "app.js" },
      "D:\\repo\\README.md",
      { name: "missing-path" },
    ] }),
    [
      { path: "D:\\repo\\src\\app.js", name: "app.js" },
      { path: "D:\\repo\\README.md", name: "README.md" },
    ],
  );
});

test("flattens thread turns into dedicated conversation entries", () => {
  const entries = entriesFromThread({
    thread: {
      id: "thread-1",
      turns: [{
        id: "turn-1",
        items: [
          { id: "user-1", type: "userMessage", content: [{ type: "text", text: "Run tests" }] },
          { id: "command-1", type: "commandExecution", command: "npm test", output: "35 passed" },
          { id: "diff-1", type: "fileChange", changes: [{ path: "src/app.js", diff: "+ok" }] },
        ],
      }],
    },
  });

  assert.deepEqual(entries.map(({ id, kind }) => ({ id, kind })), [
    { id: "user-1", kind: "user" },
    { id: "command-1", kind: "command" },
    { id: "diff-1", kind: "diff" },
  ]);
  assert.equal(entries[0].text, "Run tests");
});

test("extracts active turn ids from common response envelopes", () => {
  assert.equal(extractTurnId({ turn: { id: "turn-1" } }), "turn-1");
  assert.equal(extractTurnId({ turnId: "turn-2" }), "turn-2");
  assert.equal(extractTurnId({}), null);
});

test("notification updates preserve safe structured plan and streaming text states", () => {
  const plan = notificationToUpdate({
    method: "turn/plan/updated",
    params: { threadId: "thread-1", plan: [{ step: "Run tests", status: "in_progress" }] },
  });
  const delta = notificationToUpdate({
    method: "item/agentMessage/delta",
    params: { threadId: "thread-1", itemId: "item-1", delta: "hello" },
  });

  assert.deepEqual(plan, {
    kind: "plan",
    id: "plan:thread-1",
    threadId: "thread-1",
    plan: [{ step: "Run tests", status: "in_progress" }],
  });
  assert.deepEqual(delta, {
    kind: "assistant",
    id: "item-1",
    threadId: "thread-1",
    append: "hello",
  });
});

test("merges streaming updates by id without executing or rendering raw HTML", () => {
  const first = mergeNotification([], {
    kind: "assistant",
    id: "item-1",
    threadId: "thread-1",
    append: "<b>hello</b>",
  });
  const second = mergeNotification(first, {
    kind: "assistant",
    id: "item-1",
    threadId: "thread-1",
    append: " world",
  });

  assert.equal(second[0].text, "<b>hello</b> world");
  assert.equal(second[0].html, undefined);
});

test("only turns explicit HTTP(S) URLs into link candidates", () => {
  assert.deepEqual(safeLinks("See https://example.com/a and http://localhost:3000; ignore javascript:alert(1)"), [
    "https://example.com/a",
    "http://localhost:3000",
  ]);
});
