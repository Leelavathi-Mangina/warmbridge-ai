
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createClaimSchema,
  idempotencyKeySchema
} = require("../backend/schemas/claim.schema");

const {
  generateClaimId,
  generateClaimFingerprint
} = require("../backend/utils/idempotency");

const validInput = {
  bundleId: "BUNDLE-001",
  requestId: "REQUEST-001",
  quantity: 30
};

const validKey = "reservation-key-001";

test("accepts valid claim input", () => {
  assert.equal(
    createClaimSchema.safeParse(validInput).success,
    true
  );
});

test("rejects negative claim quantity", () => {
  assert.equal(
    createClaimSchema.safeParse({
      ...validInput,
      quantity: -10
    }).success,
    false
  );
});

test("rejects zero claim quantity", () => {
  assert.equal(
    createClaimSchema.safeParse({
      ...validInput,
      quantity: 0
    }).success,
    false
  );
});

test("rejects fractional claim quantity", () => {
  assert.equal(
    createClaimSchema.safeParse({
      ...validInput,
      quantity: 2.5
    }).success,
    false
  );
});

test("rejects client-controlled volunteer identity", () => {
  assert.equal(
    createClaimSchema.safeParse({
      ...validInput,
      volunteerId: "VOL-002"
    }).success,
    false
  );
});

test("rejects client-controlled claim status", () => {
  assert.equal(
    createClaimSchema.safeParse({
      ...validInput,
      status: "DELIVERED"
    }).success,
    false
  );
});

test("accepts valid idempotency key", () => {
  assert.equal(
    idempotencyKeySchema.safeParse(validKey).success,
    true
  );
});

test("rejects short idempotency key", () => {
  assert.equal(
    idempotencyKeySchema.safeParse("abc").success,
    false
  );
});

test("same volunteer and key produce same claim ID", () => {
  const first = generateClaimId("VOL-001", validKey);
  const second = generateClaimId("VOL-001", validKey);

  assert.equal(first, second);
});

test("different volunteers produce different claim IDs", () => {
  const first = generateClaimId("VOL-001", validKey);
  const second = generateClaimId("VOL-002", validKey);

  assert.notEqual(first, second);
});

test("different keys produce different claim IDs", () => {
  const first = generateClaimId("VOL-001", validKey);

  const second = generateClaimId(
    "VOL-001",
    "reservation-key-002"
  );

  assert.notEqual(first, second);
});

test("same payload produces same fingerprint", () => {
  const first = generateClaimFingerprint(validInput);

  const second = generateClaimFingerprint({
    ...validInput
  });

  assert.equal(first, second);
});

test("changed quantity produces different fingerprint", () => {
  const first = generateClaimFingerprint(validInput);

  const second = generateClaimFingerprint({
    ...validInput,
    quantity: 50
  });

  assert.notEqual(first, second);
});

