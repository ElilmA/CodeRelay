import { PublicError } from "./errors.js";

function objectValue(value, label) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PublicError(422, "VALIDATION_ERROR", `${label} must be an object`);
  }
  return value;
}

function approvalDecision(result) {
  const value = objectValue(result, "result");
  if (!["accept", "decline", "cancel"].includes(value.decision)) {
    throw new PublicError(
      403,
      "APPROVAL_DECISION_NOT_ALLOWED",
      "Only one-shot accept, decline, or cancel decisions are allowed remotely",
    );
  }
  return { decision: value.decision };
}

function userInputResponse(result) {
  const value = objectValue(result, "result");
  const answers = objectValue(value.answers, "result.answers");
  const entries = Object.entries(answers);
  if (entries.length === 0 || entries.length > 10) {
    throw new PublicError(422, "VALIDATION_ERROR", "result.answers must contain between 1 and 10 questions");
  }

  const sanitized = {};
  for (const [questionId, answerValue] of entries) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(questionId)) {
      throw new PublicError(422, "VALIDATION_ERROR", "question ids contain unsupported characters");
    }
    const answer = objectValue(answerValue, `result.answers.${questionId}`);
    if (!Array.isArray(answer.answers) || answer.answers.length === 0 || answer.answers.length > 3) {
      throw new PublicError(422, "VALIDATION_ERROR", "each question must contain between 1 and 3 answers");
    }
    sanitized[questionId] = {
      answers: answer.answers.map((item) => {
        if (typeof item !== "string" || item.length > 2000) {
          throw new PublicError(422, "VALIDATION_ERROR", "answer text must be at most 2000 characters");
        }
        return item;
      }),
    };
  }
  return { answers: sanitized };
}

function mcpElicitationResponse(result) {
  const value = objectValue(result, "result");
  if (!["accept", "decline", "cancel"].includes(value.action)) {
    throw new PublicError(422, "VALIDATION_ERROR", "MCP elicitation action is invalid");
  }
  const response = { action: value.action };
  if (value.action === "accept") response.content = objectValue(value.content, "result.content");
  return response;
}

export function sanitizeServerResponse(method, result) {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
    return approvalDecision(result);
  }
  if (method === "item/tool/requestUserInput") return userInputResponse(result);
  if (method === "mcpServer/elicitation/request") return mcpElicitationResponse(result);

  throw new PublicError(
    403,
    "SERVER_REQUEST_NOT_SUPPORTED",
    "This app-server request cannot be answered through CodeRelay",
  );
}

