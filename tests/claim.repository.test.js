
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  getClaimById,
  reserveClaimAtomically
} = require("../backend/repositories/claim.repository");

const {
  createReservationRecords
} = require("../backend/services/claim.service");

const TABLES = require("../backend/config/tables");

const records = createReservationRecords(
  {
    bundleId: "BUNDLE-001",
    requestId: "REQUEST-001",
    quantity: 30
  },
  "VOL-001",
  "reservation-key-001",
  new Date("2026-12-17T12:00:00.000Z")
);

const inventory = {
  bundleId: "BUNDLE-001",
  version: 1
};

const request = {
  requestId: "REQUEST-001",
  version: 2
};

async function captureTransaction() {
  let capturedCommand;

  const mockClient = {
    send: async (command) => {
      capturedCommand = command;
      return {};
    }
  };

  await reserveClaimAtomically(
    records,
    inventory,
    request,
    mockClient
  );

  return capturedCommand;
}

test("creates one transaction with five operations", async () => {
  const command = await captureTransaction();

  assert.equal(
    command.constructor.name,
    "TransactWriteCommand"
  );

  assert.equal(
    command.input.TransactItems.length,
    5
  );
});

test("protects inventory with stock and version conditions", async () => {
  const command = await captureTransaction();

  const update =
    command.input.TransactItems[0].Update;

  assert.equal(
    update.TableName,
    TABLES.INVENTORY
  );

  assert.deepEqual(update.Key, {
    bundleId: "BUNDLE-001"
  });

  assert.match(
    update.ConditionExpression,
    /availableQuantity >= :q/
  );

  assert.match(
    update.ConditionExpression,
    /#version = :expectedVersion/
  );

  assert.equal(
    update.ExpressionAttributeValues[":q"],
    30
  );

  assert.equal(
    update.ExpressionAttributeValues[":expectedVersion"],
    1
  );

  assert.match(
    update.UpdateExpression,
    /availableQuantity = availableQuantity - :q/
  );

  assert.match(
    update.UpdateExpression,
    /reservedQuantity = reservedQuantity \+ :q/
  );
});

test("protects shelter demand with quantity, status and version conditions", async () => {
  const command = await captureTransaction();

  const update =
    command.input.TransactItems[1].Update;

  assert.equal(
    update.TableName,
    TABLES.REQUESTS
  );

  assert.deepEqual(update.Key, {
    requestId: "REQUEST-001"
  });

  assert.match(
    update.ConditionExpression,
    /remainingQuantity >= :q/
  );

  assert.match(
    update.ConditionExpression,
    /#status = :open/
  );

  assert.match(
    update.ConditionExpression,
    /#version = :expectedVersion/
  );

  assert.equal(
    update.ExpressionAttributeValues[":open"],
    "OPEN"
  );

  assert.equal(
    update.ExpressionAttributeValues[":expectedVersion"],
    2
  );

  assert.equal(
    update.ExpressionAttributeValues[":q"],
    30
  );

  assert.match(
    update.UpdateExpression,
    /remainingQuantity = remainingQuantity - :q/
  );

  assert.match(
    update.UpdateExpression,
    /committedQuantity = committedQuantity \+ :q/
  );
});

test("prevents duplicate claim insertion", async () => {
  const command = await captureTransaction();

  const put =
    command.input.TransactItems[2].Put;

  assert.equal(
    put.TableName,
    TABLES.CLAIMS
  );

  assert.deepEqual(
    put.Item,
    records.claim
  );

  assert.equal(
    put.ConditionExpression,
    "attribute_not_exists(claimId)"
  );
});

test("creates initial allocation conditionally", async () => {
  const command = await captureTransaction();

  const put =
    command.input.TransactItems[3].Put;

  assert.equal(
    put.TableName,
    TABLES.CLAIM_ALLOCATIONS
  );

  assert.deepEqual(
    put.Item,
    records.allocation
  );

  assert.equal(
    put.ConditionExpression,
    "attribute_not_exists(allocationId)"
  );
});

test("creates audit event conditionally", async () => {
  const command = await captureTransaction();

  const put =
    command.input.TransactItems[4].Put;

  assert.equal(
    put.TableName,
    TABLES.AUDIT_EVENTS
  );

  assert.deepEqual(
    put.Item,
    records.auditEvent
  );

  assert.equal(
    put.ConditionExpression,
    "attribute_not_exists(eventId)"
  );
});

test("returns claim after successful transaction", async () => {
  const mockClient = {
    send: async () => ({})
  };

  const result = await reserveClaimAtomically(
    records,
    inventory,
    request,
    mockClient
  );

  assert.deepEqual(
    result,
    records.claim
  );
});

test("propagates transaction cancellation", async () => {
  const error = new Error(
    "Transaction cancelled"
  );

  error.name = "TransactionCanceledException";

  const mockClient = {
    send: async () => {
      throw error;
    }
  };

  await assert.rejects(
    () => reserveClaimAtomically(
      records,
      inventory,
      request,
      mockClient
    ),
    {
      name: "TransactionCanceledException"
    }
  );
});

test("retrieves claim with strongly consistent read", async () => {
  const mockClient = {
    send: async (command) => {
      assert.equal(
        command.constructor.name,
        "GetCommand"
      );

      assert.equal(
        command.input.TableName,
        TABLES.CLAIMS
      );

      assert.deepEqual(command.input.Key, {
        claimId: records.claim.claimId
      });

      assert.equal(
        command.input.ConsistentRead,
        true
      );

      return {
        Item: records.claim
      };
    }
  };

  const result = await getClaimById(
    records.claim.claimId,
    mockClient
  );

  assert.deepEqual(
    result,
    records.claim
  );
});

test("returns null when claim does not exist", async () => {
  const mockClient = {
    send: async () => ({})
  };

  const result = await getClaimById(
    "NON-EXISTENT-CLAIM",
    mockClient
  );

  assert.equal(result, null);
});
