
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createRequestRecord
} = require("../backend/services/request.service");

const {
  calculateRemainingDemand,
  calculateExcessCommitment
} = require("../backend/utils/requestDemand");

const validInput = {
  shelterId: "SH-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  requiredQuantity: 100,
  urgency: "HIGH"
};

test("creates request with correct initial demand", () => {
  const request = createRequestRecord(validInput);

  assert.equal(request.requiredQuantity, 100);
  assert.equal(request.committedQuantity, 0);
  assert.equal(request.deliveredQuantity, 0);
  assert.equal(request.remainingQuantity, 100);
  assert.equal(request.status, "OPEN");
  assert.equal(request.version, 1);
});

test("generates distinct request IDs", () => {
  const first = createRequestRecord(validInput);
  const second = createRequestRecord(validInput);

  assert.notEqual(first.requestId, second.requestId);
});

test("rejects negative required quantity", () => {
  assert.throws(() => {
    createRequestRecord({
      ...validInput,
      requiredQuantity: -10
    });
  });
});

test("rejects unsupported urgency", () => {
  assert.throws(() => {
    createRequestRecord({
      ...validInput,
      urgency: "UNKNOWN"
    });
  });
});

test("rejects client-controlled commitment", () => {
  assert.throws(() => {
    createRequestRecord({
      ...validInput,
      committedQuantity: 50
    });
  });
});

test("calculates remaining demand correctly", () => {
  const request = {
    requiredQuantity: 100,
    committedQuantity: 40,
    deliveredQuantity: 30
  };

  assert.equal(calculateRemainingDemand(request), 30);
});

test("remaining demand never becomes negative", () => {
  const request = {
    requiredQuantity: 50,
    committedQuantity: 40,
    deliveredQuantity: 30
  };

  assert.equal(calculateRemainingDemand(request), 0);
});

test("detects excess commitment after demand reduction", () => {
  const request = {
    requiredQuantity: 50,
    committedQuantity: 40,
    deliveredQuantity: 30
  };

  assert.equal(calculateExcessCommitment(request), 20);
});

test("returns zero excess for normal demand", () => {
  const request = {
    requiredQuantity: 100,
    committedQuantity: 40,
    deliveredQuantity: 30
  };

  assert.equal(calculateExcessCommitment(request), 0);
});

test("identifies all commitments as excess when demand is already met", () => {
  const request = {
    requiredQuantity: 20,
    committedQuantity: 40,
    deliveredQuantity: 30
  };

  assert.equal(calculateExcessCommitment(request), 40);
});

test("fully committed request remains open until delivery", () => {
  const request = createRequestRecord(validInput);

  request.committedQuantity = 100;
  request.remainingQuantity =
    calculateRemainingDemand(request);

  assert.equal(request.remainingQuantity, 0);
  assert.equal(request.status, "OPEN");
});
