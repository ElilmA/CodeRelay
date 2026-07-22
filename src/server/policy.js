import fs from "node:fs";

import { PublicError } from "./errors.js";
import { isPathInside } from "./paths.js";

export const ALLOWED_RPC_METHODS = new Set([
  "thread/start",
  "thread/resume",
  "thread/list",
  "thread/read",
  "thread/search",
  "thread/name/set",
  "thread/archive",
  "thread/unarchive",
  "thread/goal/get",
  "turn/start",
  "turn/steer",
  "turn/interrupt",
  "fuzzyFileSearch",
  "skills/list",
  "model/list",
]);

const MAX_TEXT_LENGTH = 100_000;
const MAX_QUERY_LENGTH = 256;
const MAX_INPUT_ITEMS = 32;

function objectValue(value, label = "params") {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new PublicError(422, "VALIDATION_ERROR", `${label} must be an object`);
  }
  return value;
}

function requiredString(value, label, maxLength = 512) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new PublicError(422, "VALIDATION_ERROR", `${label} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

function optionalString(value, label, maxLength = 512) {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, label, maxLength);
}

function workspacePath(value, label, workspace) {
  const candidate = requiredString(value, label, 4096);
  if (!isPathInside(workspace, candidate)) {
    throw new PublicError(403, "PATH_OUTSIDE_WORKSPACE", `${label} must stay inside the configured workspace`);
  }
  let realWorkspace;
  let realCandidate;
  try {
    realWorkspace = fs.realpathSync.native(workspace);
    realCandidate = fs.realpathSync.native(candidate);
  } catch {
    throw new PublicError(422, "PATH_NOT_FOUND", `${label} must reference an existing workspace file`);
  }
  if (!isPathInside(realWorkspace, realCandidate)) {
    throw new PublicError(403, "PATH_OUTSIDE_WORKSPACE", `${label} must stay inside the configured workspace`);
  }
  return realCandidate;
}

function sanitizeInput(input, workspace) {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_INPUT_ITEMS) {
    throw new PublicError(422, "VALIDATION_ERROR", `input must contain between 1 and ${MAX_INPUT_ITEMS} items`);
  }

  return input.map((item, index) => {
    const value = objectValue(item, `input[${index}]`);

    if (value.type === "text") {
      return {
        type: "text",
        text: requiredString(value.text, `input[${index}].text`, MAX_TEXT_LENGTH),
      };
    }

    if (value.type === "mention") {
      return {
        type: "mention",
        name: requiredString(value.name, `input[${index}].name`, 260),
        path: workspacePath(value.path, `input[${index}].path`, workspace),
      };
    }

    if (value.type === "localImage") {
      return {
        type: "localImage",
        path: workspacePath(value.path, `input[${index}].path`, workspace),
      };
    }

    throw new PublicError(403, "INPUT_TYPE_NOT_ALLOWED", `input type ${String(value.type)} is not exposed remotely`);
  });
}

function safeThreadParams(params, workspace) {
  return {
    cwd: workspace,
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
  };
}

function sanitizeThreadList(params, workspace) {
  const limit = Number.isInteger(params.limit) ? Math.min(Math.max(params.limit, 1), 100) : 50;
  const result = { cwd: workspace, limit };

  if (typeof params.archived === "boolean") result.archived = params.archived;
  if (params.cursor !== undefined && params.cursor !== null) result.cursor = requiredString(params.cursor, "params.cursor", 2048);
  if (params.searchTerm !== undefined && params.searchTerm !== null) {
    result.searchTerm = requiredString(params.searchTerm, "params.searchTerm", MAX_QUERY_LENGTH);
  }
  if (["asc", "desc"].includes(params.sortDirection)) result.sortDirection = params.sortDirection;
  if (["created_at", "updated_at"].includes(params.sortKey)) result.sortKey = params.sortKey;

  return result;
}

export function sanitizeRpcRequest(request, { workspace }) {
  const value = objectValue(request, "request");
  const method = requiredString(value.method, "method", 128);
  const params = objectValue(value.params);

  if (!ALLOWED_RPC_METHODS.has(method)) {
    throw new PublicError(403, "METHOD_NOT_ALLOWED", "RPC method is not exposed by CodeRelay");
  }

  if (method === "thread/start") {
    return { method, params: safeThreadParams(params, workspace) };
  }

  if (method === "thread/resume") {
    return {
      method,
      params: {
        threadId: requiredString(params.threadId, "params.threadId"),
        ...safeThreadParams(params, workspace),
      },
    };
  }

  if (method === "thread/list") {
    return { method, params: sanitizeThreadList(params, workspace) };
  }

  if (method === "thread/read") {
    return {
      method,
      params: {
        threadId: requiredString(params.threadId, "params.threadId"),
        includeTurns: params.includeTurns !== false,
      },
    };
  }

  if (method === "thread/search") {
    return {
      method,
      params: {
        query: requiredString(params.query, "params.query", MAX_QUERY_LENGTH),
        limit: Number.isInteger(params.limit) ? Math.min(Math.max(params.limit, 1), 100) : 50,
      },
    };
  }

  if (method === "thread/name/set") {
    return {
      method,
      params: {
        threadId: requiredString(params.threadId, "params.threadId"),
        name: requiredString(params.name, "params.name", 200),
      },
    };
  }

  if (method === "thread/archive" || method === "thread/unarchive" || method === "thread/goal/get") {
    return { method, params: { threadId: requiredString(params.threadId, "params.threadId") } };
  }

  if (method === "turn/start") {
    const result = {
      threadId: requiredString(params.threadId, "params.threadId"),
      input: sanitizeInput(params.input, workspace),
      cwd: workspace,
      approvalPolicy: "on-request",
    };
    const clientUserMessageId = optionalString(params.clientUserMessageId, "params.clientUserMessageId", 200);
    if (clientUserMessageId) result.clientUserMessageId = clientUserMessageId;
    return { method, params: result };
  }

  if (method === "turn/steer") {
    return {
      method,
      params: {
        threadId: requiredString(params.threadId, "params.threadId"),
        expectedTurnId: requiredString(params.expectedTurnId, "params.expectedTurnId"),
        input: sanitizeInput(params.input, workspace),
      },
    };
  }

  if (method === "turn/interrupt") {
    return {
      method,
      params: {
        threadId: requiredString(params.threadId, "params.threadId"),
        turnId: requiredString(params.turnId, "params.turnId"),
      },
    };
  }

  if (method === "fuzzyFileSearch") {
    return {
      method,
      params: {
        query: optionalString(params.query, "params.query", MAX_QUERY_LENGTH) ?? "",
        roots: [workspace],
      },
    };
  }

  if (method === "skills/list") {
    return { method, params: { cwds: [workspace] } };
  }

  if (method === "model/list") {
    return { method, params: {} };
  }

  throw new PublicError(403, "METHOD_NOT_ALLOWED", "RPC method is not exposed by CodeRelay");
}
