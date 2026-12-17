
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createReservationRecords
} = require("../backend/services/claim.service");

const validInput = {
  bundleId: "BUNDLE-001",
  requestId: "REQUEST-001",
  quantity: 30
};

const volunteerId = "VOL-001";
const key = "reservation-key-001";

const fixedTime = new Date(
  "2026-12-17T12:00:00.000Z"
);

function createRecords() {
  return createReservationRecords(
    validInput,
    volunteerId,
    key,
    fixedTime
  );
}

test("creates reservation with correct initial state", () => {
  const { claim } = createRecords();

  assert.equal(claim.volunteerId, volunteerId);
  assert.equal(claim.quantity, 30);
  assert.equal(claim.deliveredQuantity, 0);
  assert.equal(claim.status, "RESERVED");
  assert.equal(claim.version, 1);
});

test("sets reservation expiry to 30 minutes", () => {
  const { claim } = createRecords();

  assert.equal(
    claim.expiresAt,
    "2026-12-17T12:30:00.000Z"
  );
});

test("creates matching initial allocation", () => {
  const { claim, allocation } = createRecords();

  assert.equal(
    allocation.claimId,
    claim.claimId
  );

  assert.equal(
    allocation.requestId,
    claim.requestId
  );

  assert.equal(
    allocation.quantity,
    claim.quantity
  );

  assert.equal(allocation.deliveredQuantity, 0);
  assert.equal(allocation.status, "ACTIVE");
});

test("creates correct reservation audit event", () => {
  const { claim, auditEvent } = createRecords();

  assert.equal(
    auditEvent.entityId,
    claim.claimId
  );

  assert.equal(
    auditEvent.eventType,
    "CLAIM_RESERVED"
  );

  assert.equal(
    auditEvent.performedBy,
    volunteerId
  );

  assert.equal(auditEvent.quantity, 30);
  assert.equal(auditEvent.previousStatus, null);
  assert.equal(auditEvent.newStatus, "RESERVED");
});

test("generates deterministic reservation record IDs", () => {
  const first = createRecords();
  const second = createRecords();

  assert.equal(
    first.claim.claimId,
    second.claim.claimId
  );

  assert.equal(
    first.allocation.allocationId,
    second.allocation.allocationId
  );

  assert.equal(
    first.auditEvent.eventId,
    second.auditEvent.eventId
  );
});

test("rejects missing volunteer identity", () => {
  assert.throws(
    () => createReservationRecords(
      validInput,
      "",
      key,
      fixedTime
    ),
    /Volunteer identity is required/
  );
});

test("rejects invalid reservation quantity", () => {
  assert.throws(() => {
    createReservationRecords(
      {
        ...validInput,
        quantity: -30
      },
      volunteerId,
      key,
      fixedTime
    );
  });
});

test("rejects invalid idempotency key", () => {
  assert.throws(() => {
    createReservationRecords(
      validInput,
      volunteerId,
      "abc",
      fixedTime
    );
  });
});
