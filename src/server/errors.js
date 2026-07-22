export class PublicError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = "PublicError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toErrorBody(error) {
  if (error instanceof PublicError) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
    };
  }

  return {
    status: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "The request could not be completed",
        details: null,
      },
    },
  };
}

