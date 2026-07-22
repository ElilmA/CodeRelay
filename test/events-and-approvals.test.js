import assert from "node:assert/strict";
import test from "node:test";

import { sanitizeServerResponse } from "../src/server/approvals.js";
import { PublicError } from "../src/server/errors.js";
import { EventHub } from "../src/server/event-hub.js";

test("event hub caps history and replays events after the requested id", () => {
  const hub = new EventHub({ capacity: 3 });
  hub.publish("one", { n: 1 });
  hub.publish("two", { n: 2 });
  hub.publish("three", { n: 3 });
  hub.publish("four", { n: 4 });

  assert.deepEqual(
    hub.eventsAfter(0).map((event) => event.id),
    [2, 3, 4],
  );
  assert.deepEqual(
    hub.eventsAfter(2).map((event) => event.type),
    ["three", "four"],
  );
});

test("event subscribers receive replay followed by live events", () => {
  const hub = new EventHub({ capacity: 10 });
  hub.publish("before", { n: 1 });
  const received = [];
  const unsubscribe = hub.subscribe({ afterId: 0, onEvent: (event) => received.push(event) });
  hub.publish("after", { n: 2 });
  unsubscribe();
  hub.publish("ignored", { n: 3 });

  assert.deepEqual(
    received.map((event) => event.type),
    ["before", "after"],
  );
});

test("command and file approvals allow one-shot accept, decline, or cancel", () => {
  for (const method of ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]) {
    assert.deepEqual(sanitizeServerResponse(method, { decision: "accept" }), { decision: "accept" });
    assert.deepEqual(sanitizeServerResponse(method, { decision: "decline" }), { decision: "decline" });
    assert.deepEqual(sanitizeServerResponse(method, { decision: "cancel" }), { decision: "cancel" });
  }
});

test("approval responses reject session-wide permission expansion", () => {
  assert.throws(
    () => sanitizeServerResponse("item/commandExecution/requestApproval", { decision: "acceptForSession" }),
    (error) => error instanceof PublicError && error.code === "APPROVAL_DECISION_NOT_ALLOWED",
  );
});

test("user-input responses are bounded and preserve question ids", () => {
  assert.deepEqual(
    sanitizeServerResponse("item/tool/requestUserInput", {
      answers: {
        environment: { answers: ["staging"] },
        confirmation: { answers: ["yes"] },
      },
    }),
    {
      answers: {
        environment: { answers: ["staging"] },
        confirmation: { answers: ["yes"] },
      },
    },
  );

  assert.throws(
    () =>
      sanitizeServerResponse("item/tool/requestUserInput", {
        answers: { secret: { answers: ["x".repeat(5000)] } },
      }),
    (error) => error instanceof PublicError && error.code === "VALIDATION_ERROR",
  );
});

test("unsupported permission-grant requests fail closed", () => {
  assert.throws(
    () => sanitizeServerResponse("item/permissions/requestApproval", { permissions: { network: { enabled: true } } }),
    (error) => error instanceof PublicError && error.code === "SERVER_REQUEST_NOT_SUPPORTED",
  );
});

