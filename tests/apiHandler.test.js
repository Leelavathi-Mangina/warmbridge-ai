const test = require("node:test");

const assert = require("node:assert/strict");

const { handler } = require("../backend/handlers/api-handler");

// Helper to simulate API Gateway REST requests
function createEvent({
  method = "GET",
  path = "/api/v1/health",
  role,
  userId = "test-user-123",
  tokenUse = "access",
  body,
  headers = {},
} = {}) {
  const event = {
    httpMethod: method,
    path,
    headers,

    requestContext: {
      requestId: "test-request",
    },
  };

  if (role !== undefined) {
    event.requestContext.authorizer = {
      claims: {
        sub: userId,
        token_use: tokenUse,
        "cognito:groups": role,
      },
    };
  }

  if (body !== undefined) {
    event.body = typeof body === "string" ? body : JSON.stringify(body);
  }

  return event;
}

// Verify error status and response code
function assertError(response, status, code) {
  assert.equal(response.statusCode, status);

  const body = JSON.parse(response.body);

  assert.equal(body.success, false);

  assert.equal(body.error.code, code);
}

// 1. Public health endpoint
test("health endpoint works without authentication", async () => {
  const response = await handler(createEvent());

  assert.equal(response.statusCode, 200);

  const body = JSON.parse(response.body);

  assert.equal(body.success, true);

  assert.equal(body.data.status, "healthy");
});

// 2. Authentication required
test("rejects unauthenticated inventory access", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/inventory",
    }),
  );

  assertError(response, 401, "UNAUTHENTICATED");
});

// 3. Reject ID tokens
test("rejects non-access tokens", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/inventory",
      role: "VOLUNTEER",
      tokenUse: "id",
    }),
  );

  assertError(response, 401, "INVALID_TOKEN_TYPE");
});

// 4. Reject unknown roles
test("rejects unsupported application roles", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/inventory",
      role: "ADMIN",
    }),
  );

  assertError(response, 403, "INVALID_USER_ROLE");
});

// 5. Reject ambiguous roles
test("rejects multiple application roles", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/inventory",
      role: "VOLUNTEER,COORDINATOR",
    }),
  );

  assertError(response, 403, "INVALID_USER_ROLE");
});

// 6. Volunteer cannot create inventory
test("rejects inventory creation by volunteer", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "VOLUNTEER",
    }),
  );

  assertError(response, 403, "ACCESS_DENIED");
});

// 7. Shelter cannot create inventory
test("rejects inventory creation by shelter", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "SHELTER",
    }),
  );

  assertError(response, 403, "ACCESS_DENIED");
});

// 8. Volunteer cannot modify demand
test("rejects demand modification by volunteer", async () => {
  const response = await handler(
    createEvent({
      method: "PATCH",
      path: "/api/v1/requests/request-1",
      role: "VOLUNTEER",
    }),
  );

  assertError(response, 403, "ACCESS_DENIED");
});

// 9. Coordinator cannot claim as volunteer
test("rejects reservation by coordinator", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/claims",
      role: "COORDINATOR",
    }),
  );

  assertError(response, 403, "ACCESS_DENIED");
});

// 10. Missing request body
test("rejects missing JSON body", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "COORDINATOR",
    }),
  );

  assertError(response, 400, "BODY_REQUIRED");
});

// 11. Invalid JSON
test("rejects malformed JSON", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "COORDINATOR",
      body: '{"quantity":',
    }),
  );

  assertError(response, 400, "INVALID_JSON");
});

// 12. Invalid body type
test("rejects JSON array request body", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "COORDINATOR",
      body: [],
    }),
  );

  assertError(response, 400, "INVALID_BODY");
});

// 13. Oversized body
test("rejects oversized request body", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "COORDINATOR",
      body: {
        notes: "a".repeat(33000),
      },
    }),
  );

  assertError(response, 413, "BODY_TOO_LARGE");
});

// 14. Missing idempotency key
test("rejects reservation without idempotency key", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/claims",
      role: "VOLUNTEER",
      body: {
        bundleId: "bundle-1",
        requestId: "request-1",
        quantity: 10,
      },
    }),
  );

  assertError(response, 400, "IDEMPOTENCY_KEY_REQUIRED");
});

// 15. Reject invalid inventory quantity
test("rejects negative inventory quantity", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/inventory",
      role: "COORDINATOR",
      body: {
        collectionPointId: "point-1",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        condition: "GOOD",
        quantity: -10,
      },
    }),
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 16. Reject conflicting identifiers
test("rejects request ID conflicting with URL", async () => {
  const response = await handler(
    createEvent({
      method: "PATCH",
      path: "/api/v1/requests/request-1",
      role: "COORDINATOR",
      body: {
        requestId: "request-2",
        requiredQuantity: 10,
        expectedVersion: 1,
      },
    }),
  );

  assertError(response, 400, "IDENTIFIER_MISMATCH");
});

// 17. Unknown API endpoint
test("returns 404 for unknown authenticated route", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/unknown",
      role: "VOLUNTEER",
    }),
  );

  assertError(response, 404, "ROUTE_NOT_FOUND");
});

// 18. Current authenticated user
test("returns verified volunteer identity", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/me",
      role: "VOLUNTEER",
      userId: "volunteer-123",
    }),
  );

  assert.equal(response.statusCode, 200);

  const body = JSON.parse(response.body);

  assert.equal(body.data.userId, "volunteer-123");

  assert.equal(body.data.role, "VOLUNTEER");
});

// 19. Reject client-controlled identity
test("rejects volunteer identity supplied in reservation body", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/claims",
      role: "VOLUNTEER",
      headers: {
        "idempotency-key": "test-key-123456789",
      },
      body: {
        bundleId: "bundle-1",
        requestId: "request-1",
        quantity: 10,
        volunteerId: "another-volunteer",
      },
    }),
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 20. Reject missing subject identifier
test("rejects token without valid user identity", async () => {
  const response = await handler(
    createEvent({
      path: "/api/v1/inventory",
      role: "VOLUNTEER",
      userId: "",
    }),
  );

  assertError(response, 401, "UNAUTHENTICATED");
});

// 21. AI extraction requires authentication
test("rejects unauthenticated AI extraction", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      body: {
        text: "We need 20 blankets.",
      },
    })
  );

  assertError(response, 401, "UNAUTHENTICATED");
});

// 22. Volunteer cannot access AI extraction
test("rejects AI extraction by volunteer", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "VOLUNTEER",
      body: {
        text: "We need 20 blankets.",
      },
    })
  );

  assertError(response, 403, "ACCESS_DENIED");
});

// 23. Reject ID token
test("rejects ID token for AI extraction", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "SHELTER",
      tokenUse: "id",
      body: {
        text: "We need 20 blankets.",
      },
    })
  );

  assertError(response, 401, "INVALID_TOKEN_TYPE");
});

// 24. Shelter role reaches input validation
test("validates AI extraction input for shelter", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "SHELTER",
      body: {
        text: "",
      },
    })
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 25. Coordinator role reaches input validation
test("validates AI extraction input for coordinator", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "COORDINATOR",
      body: {
        text: "",
      },
    })
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 26. Reject missing request body
test("rejects missing AI extraction body", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "SHELTER",
    })
  );

  assertError(response, 400, "BODY_REQUIRED");
});

// 27. Reject excessive text length
test("rejects oversized AI extraction text", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "SHELTER",
      body: {
        text: "a".repeat(1001),
      },
    })
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 28. Reject unexpected fields
test("rejects client-controlled AI configuration", async () => {
  const response = await handler(
    createEvent({
      method: "POST",
      path: "/api/v1/ai/extract-request",
      role: "SHELTER",
      body: {
        text: "We need 20 blankets.",
        model: "another-model",
      },
    })
  );

  assertError(response, 400, "VALIDATION_ERROR");
});

// 29. Safe fallback when API key is missing
test("returns safe AI configuration error", async () => {
  const previousKey = process.env.GEMINI_API_KEY;

  try {
    delete process.env.GEMINI_API_KEY;

    const response = await handler(
      createEvent({
        method: "POST",
        path: "/api/v1/ai/extract-request",
        role: "SHELTER",
        body: {
          text: "We need 20 blankets.",
        },
      })
    );

    assertError(response, 503, "AI_NOT_CONFIGURED");

    const body = JSON.parse(response.body);

    assert.match(body.error.message, /manually/i);

  } finally {
    if (previousKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = previousKey;
    }
  }
});

// 30. Successful extraction through API handler
test("returns successful AI suggestions through API", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousFetch = globalThis.fetch;

  try {
    process.env.GEMINI_API_KEY = "mock-api-key";

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,

      json: async () => ({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    items: [
                      {
                        itemType: "BLANKET",
                        quantity: 20,
                        sizeCategory: "GENERAL",
                      },
                    ],
                    requiresClarification: false,
                    clarificationQuestions: [],
                    unsupportedItems: [],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    const response = await handler(
      createEvent({
        method: "POST",
        path: "/api/v1/ai/extract-request",
        role: "SHELTER",
        body: {
          text: "We need 20 blankets.",
        },
      })
    );

    assert.equal(response.statusCode, 200);

    const body = JSON.parse(response.body);

    assert.equal(body.success, true);
    assert.equal(body.data.items[0].quantity, 20);
    assert.equal(body.data.items[0].itemType, "BLANKET");
    assert.equal(body.data.requiresHumanReview, true);

  } finally {
    globalThis.fetch = previousFetch;

    if (previousKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = previousKey;
    }
  }
});