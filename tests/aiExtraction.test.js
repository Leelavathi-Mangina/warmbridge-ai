const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractShelterRequest,
  applySafetyChecks,
} = require("../backend/services/aiExtraction.service");

const {
  aiExtractionInputSchema,
  aiExtractionOutputSchema,
} = require("../backend/schemas/aiExtraction.schema");

// Reusable valid AI output.
function validOutput() {
  return {
    items: [
      {
        itemType: "JACKET",
        quantity: 20,
        sizeCategory: "CHILD",
      },
    ],
    requiresClarification: false,
    clarificationQuestions: [],
    unsupportedItems: [],
  };
}

// Simulate a successful Gemini response.
function mockGemini(output) {
  return async () => ({
    ok: true,
    status: 200,

    json: async () => ({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              { text: JSON.stringify(output) },
            ],
          },
        },
      ],

      usageMetadata: {
        promptTokenCount: 600,
        candidatesTokenCount: 50,
        totalTokenCount: 650,
      },
    }),
  });
}

// Dependency injection avoids real API calls.
function dependencies(fetchImpl) {
  return {
    apiKey: "mock-api-key",
    model: "gemini-3.1-flash-lite",
    fetchImpl,
  };
}

// 1. Valid input
test("accepts valid shelter text", () => {
  const result = aiExtractionInputSchema.safeParse({
    text: "We need 20 jackets.",
  });

  assert.equal(result.success, true);
});

// 2. Empty input
test("rejects empty input", () => {
  assert.equal(
    aiExtractionInputSchema.safeParse({
      text: " ",
    }).success,
    false
  );
});

// 3. Excessive input length
test("rejects input exceeding 1000 characters", () => {
  assert.equal(
    aiExtractionInputSchema.safeParse({
      text: "a".repeat(1001),
    }).success,
    false
  );
});

// 4. Invalid item type
test("rejects unsupported item type in extracted items", () => {
  const output = validOutput();
  output.items[0].itemType = "FOOD";

  assert.equal(
    aiExtractionOutputSchema.safeParse(output).success,
    false
  );
});

// 5. Negative quantity
test("rejects negative quantity", () => {
  const output = validOutput();
  output.items[0].quantity = -10;

  assert.equal(
    aiExtractionOutputSchema.safeParse(output).success,
    false
  );
});

// 6. Fractional quantity
test("rejects fractional quantity", () => {
  const output = validOutput();
  output.items[0].quantity = 2.5;

  assert.equal(
    aiExtractionOutputSchema.safeParse(output).success,
    false
  );
});

// 7. Invalid size
test("rejects invalid size category", () => {
  const output = validOutput();
  output.items[0].sizeCategory = "INVALID";

  assert.equal(
    aiExtractionOutputSchema.safeParse(output).success,
    false
  );
});

// 8. Unexpected AI fields
test("rejects unexpected urgency field", () => {
  const output = validOutput();
  output.items[0].urgency = "HIGH";

  assert.equal(
    aiExtractionOutputSchema.safeParse(output).success,
    false
  );
});

// 9. Valid extraction
test("returns validated AI extraction", async () => {
  const result = await extractShelterRequest(
    { text: "We need 20 jackets for children." },
    dependencies(mockGemini(validOutput()))
  );

  assert.equal(result.items[0].itemType, "JACKET");
  assert.equal(result.items[0].quantity, 20);
  assert.equal(result.items[0].sizeCategory, "CHILD");
  assert.equal(result.requiresClarification, false);
});

// 10. Mandatory human review indicator
test("always requires human review", async () => {
  const result = await extractShelterRequest(
    { text: "We need 20 jackets for children." },
    dependencies(mockGemini(validOutput()))
  );

  assert.equal(result.requiresHumanReview, true);
});

// 11. Metadata
test("returns model and token metadata", async () => {
  const result = await extractShelterRequest(
    { text: "We need 20 jackets for children." },
    dependencies(mockGemini(validOutput()))
  );

  assert.equal(result.metadata.provider, "Google Gemini");
  assert.equal(result.metadata.model, "gemini-3.1-flash-lite");
  assert.equal(result.metadata.totalTokens, 650);
  assert.ok(result.metadata.latencyMs >= 0);
});

// 12. Approximate quantity guardrail
test("clears approximate quantity", () => {
  const result = applySafetyChecks(
    "Around 20 jackets for children.",
    validOutput()
  );

  assert.equal(result.items[0].quantity, null);
  assert.equal(result.requiresClarification, true);
});

// 13. Mixed size guardrail
test("clears uncertain size distribution", () => {
  const result = applySafetyChecks(
    "20 jackets, mostly for kids.",
    validOutput()
  );

  assert.equal(result.items[0].quantity, 20);
  assert.equal(result.items[0].sizeCategory, "UNKNOWN");
  assert.equal(result.requiresClarification, true);
});

// 14. Original AI failure regression
test("corrects approximate quantity and mixed size together", () => {
  const output = validOutput();
  output.items[0].quantity = 30;

  const result = applySafetyChecks(
    "Around 30 jackets, mostly for kids.",
    output
  );

  assert.equal(result.items[0].quantity, null);
  assert.equal(result.items[0].sizeCategory, "UNKNOWN");
  assert.equal(result.requiresClarification, true);
  assert.ok(result.clarificationQuestions.length >= 2);
});

// 15. Telugu approximation guardrail
test("detects Telugu approximate quantity", () => {
  const result = applySafetyChecks(
    "సుమారు 20 jackets కావాలి",
    validOutput()
  );

  assert.equal(result.items[0].quantity, null);
  assert.equal(result.requiresClarification, true);
});

// 16. Missing quantity consistency
test("requires clarification when quantity is null", () => {
  const output = validOutput();
  output.items[0].quantity = null;

  const result = applySafetyChecks(
    "We need jackets for children.",
    output
  );

  assert.equal(result.requiresClarification, true);
  assert.ok(result.clarificationQuestions.length > 0);
});

// 17. Unknown size consistency
test("requires clarification when size is unknown", () => {
  const output = validOutput();
  output.items[0].sizeCategory = "UNKNOWN";

  const result = applySafetyChecks(
    "We need 20 jackets.",
    output
  );

  assert.equal(result.requiresClarification, true);
});

// 18. Unsupported items
test("preserves unsupported items", async () => {
  const output = {
    items: [],
    requiresClarification: false,
    clarificationQuestions: [],
    unsupportedItems: ["food packets"],
  };

  const result = await extractShelterRequest(
    { text: "We need 50 food packets." },
    dependencies(mockGemini(output))
  );

  assert.equal(result.items.length, 0);
  assert.deepEqual(
    result.unsupportedItems,
    ["food packets"]
  );
});

// 19. Empty extraction
test("requests clarification for empty extraction", () => {
  const result = applySafetyChecks(
    "Please help us.",
    {
      items: [],
      requiresClarification: false,
      clarificationQuestions: [],
      unsupportedItems: [],
    }
  );

  assert.equal(result.requiresClarification, true);
  assert.ok(result.clarificationQuestions.length > 0);
});

// 20. Missing API key
test("handles missing API key", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      {
        apiKey: "",
        fetchImpl: async () => {
          assert.fail("Provider must not be called");
        },
      }
    ),
    { code: "AI_NOT_CONFIGURED" }
  );
});

// 21. Provider rate limit
test("handles Gemini rate limit", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => ({
        ok: false,
        status: 429,
      }))
    ),
    { code: "AI_RATE_LIMIT" }
  );
});

// 22. Provider failure
test("handles Gemini server failure", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => ({
        ok: false,
        status: 500,
      }))
    ),
    { code: "AI_PROVIDER_ERROR" }
  );
});

// 23. Network failure
test("handles network connection failure", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => {
        throw new Error("Network unavailable");
      })
    ),
    { code: "AI_CONNECTION_ERROR" }
  );
});

// 24. Timeout
test("handles AI timeout", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => {
        const error = new Error("Timed out");
        error.name = "TimeoutError";
        throw error;
      })
    ),
    { code: "AI_TIMEOUT" }
  );
});

// 25. Incomplete response
test("rejects incomplete Gemini response", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => ({
        ok: true,
        json: async () => ({
          candidates: [
            { finishReason: "MAX_TOKENS" },
          ],
        }),
      }))
    ),
    { code: "AI_INCOMPLETE_RESPONSE" }
  );
});

// 26. Invalid JSON
test("rejects malformed AI JSON", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => ({
        ok: true,
        json: async () => ({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [{ text: "not valid JSON" }],
              },
            },
          ],
        }),
      }))
    ),
    { code: "AI_INVALID_JSON" }
  );
});

// 27. Invalid output schema
test("rejects structurally invalid AI output", async () => {
  const output = validOutput();
  output.items[0].quantity = -20;

  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(mockGemini(output))
    ),
    { code: "AI_INVALID_OUTPUT" }
  );
});

// 28. Empty AI response
test("rejects empty AI response", async () => {
  await assert.rejects(
    () => extractShelterRequest(
      { text: "We need 20 jackets." },
      dependencies(async () => ({
        ok: true,
        json: async () => ({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [{ text: "" }],
              },
            },
          ],
        }),
      }))
    ),
    { code: "AI_EMPTY_RESPONSE" }
  );
});