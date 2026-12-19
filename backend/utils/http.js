const { ZodError } = require("zod");

const AppError = require("./AppError");


// Standard JSON response for API Gateway
function jsonResponse(statusCode, data) {
  return {
    statusCode,

    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },

    body: JSON.stringify(data),
  };
}


// Standard successful response
function successResponse(data, statusCode = 200) {
  return jsonResponse(statusCode, {
    success: true,
    data,
  });
}


// Standard error response
function errorResponse(
  statusCode,
  code,
  message,
  details
) {
  return jsonResponse(statusCode, {
    success: false,

    error: {
      code,
      message,

      ...(details !== undefined
        ? { details }
        : {}),
    },
  });
}


// Parse incoming API Gateway request body
function parseJsonBody(event) {
  if (
    typeof event.body !== "string" ||
    !event.body.trim()
  ) {
    throw new AppError(
      "Request body is required",
      400,
      "BODY_REQUIRED"
    );
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;


  // Limit JSON request size to 32 KB
  if (Buffer.byteLength(rawBody, "utf8") > 32768) {
    throw new AppError(
      "Request body is too large",
      413,
      "BODY_TOO_LARGE"
    );
  }


  let parsed;

  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new AppError(
      "Request body contains invalid JSON",
      400,
      "INVALID_JSON"
    );
  }


  // Accept JSON objects only
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new AppError(
      "Request body must be a JSON object",
      400,
      "INVALID_BODY"
    );
  }

  return parsed;
}


// Retrieve headers without case sensitivity
function getHeader(event, headerName) {
  const headers = event.headers ?? {};

  const matchingKey = Object.keys(headers).find(
    (key) =>
      key.toLowerCase() === headerName.toLowerCase()
  );

  return matchingKey
    ? headers[matchingKey]
    : undefined;
}


// Retrieve required idempotency key
function getIdempotencyKey(event) {
  const key = getHeader(event, "Idempotency-Key");

  if (typeof key !== "string" || !key.trim()) {
    throw new AppError(
      "Idempotency-Key header is required",
      400,
      "IDEMPOTENCY_KEY_REQUIRED"
    );
  }

  return key;
}


// Centralized error handling
function handleError(error, requestId) {

  // Expected business logic errors
  if (error instanceof AppError) {
    if (error.statusCode >= 500) {
      console.error(JSON.stringify({
        requestId,
        errorName: error.name,
        errorCode: error.code,
      }));

      return errorResponse(
        500,
        "INTERNAL_ERROR",
        "An internal server error occurred"
      );
    }

    return errorResponse(
      error.statusCode,
      error.code,
      error.message
    );
  }


  // Zod input validation errors
  if (error instanceof ZodError) {
    const details = error.issues.map((issue) => ({
      field: issue.path.join("."),
      code: issue.code,
    }));

    return errorResponse(
      400,
      "VALIDATION_ERROR",
      "Request validation failed",
      details
    );
  }


  // Unexpected internal errors
  console.error(JSON.stringify({
    requestId,
    errorName: error?.name ?? "UnknownError",
  }));

  return errorResponse(
    500,
    "INTERNAL_ERROR",
    "An internal server error occurred"
  );
}


module.exports = {
  jsonResponse,
  successResponse,
  errorResponse,
  parseJsonBody,
  getHeader,
  getIdempotencyKey,
  handleError,
};