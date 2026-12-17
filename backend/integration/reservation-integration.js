const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const {
  GetCommand,
  DeleteCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
  createInventoryRecord
} = require("../services/inventory.service");

const {
  createRequestRecord
} = require("../services/request.service");

const {
  saveInventory,
  getInventoryById
} = require("../repositories/inventory.repository");

const {
  saveRequest,
  getRequestById
} = require("../repositories/request.repository");

const {
  getClaimById
} = require("../repositories/claim.repository");

const {
  reserveClaim
} = require("../services/reservation.service");

const {
  generateClaimId
} = require("../utils/idempotency");

const {
  isInventoryConsistent
} = require("../utils/inventoryInvariant");

async function readRecord(TableName, Key) {
  const result = await docClient.send(
    new GetCommand({
      TableName,
      Key,
      ConsistentRead: true
    })
  );

  return result.Item ?? null;
}

async function runReservationIntegrationTest() {
  const testId = randomUUID();

  const volunteerId = `test-volunteer-${testId}`;
  const idempotencyKey = randomUUID();

  const claimId = generateClaimId(
    volunteerId,
    idempotencyKey
  );

  const inventory = createInventoryRecord({
    collectionPointId: `test-point-${testId}`,
    itemType: "BLANKET",
    sizeCategory: "GENERAL",
    condition: "GOOD",
    quantity: 100
  });

  const request = createRequestRecord({
    shelterId: `test-shelter-${testId}`,
    itemType: "BLANKET",
    sizeCategory: "GENERAL",
    requiredQuantity: 80,
    urgency: "HIGH"
  });

  const cleanupTargets = [
    {
      TableName: TABLES.AUDIT_EVENTS,
      Key: { eventId: `${claimId}#RESERVED` }
    },
    {
      TableName: TABLES.CLAIM_ALLOCATIONS,
      Key: { allocationId: `${claimId}#1` }
    },
    {
      TableName: TABLES.CLAIMS,
      Key: { claimId }
    },
    {
      TableName: TABLES.REQUESTS,
      Key: { requestId: request.requestId }
    },
    {
      TableName: TABLES.INVENTORY,
      Key: { bundleId: inventory.bundleId }
    }
  ];

  const passedChecks = [];
  let failure = null;
  let finalState = null;
  let cleanupResults = [];

  try {
    // Step 1: Insert sample inventory.
    await saveInventory(inventory);

    passedChecks.push("Inventory created");

    // Step 2: Insert sample shelter request.
    await saveRequest(request);

    passedChecks.push("Shelter request created");

    // Step 3: Execute actual reservation.
    const result = await reserveClaim(
      {
        bundleId: inventory.bundleId,
        requestId: request.requestId,
        quantity: 30
      },
      volunteerId,
      idempotencyKey
    );

    assert.equal(result.replayed, false);
    assert.equal(result.claim.claimId, claimId);
    assert.equal(result.claim.status, "RESERVED");

    passedChecks.push("Atomic reservation succeeded");

    // Step 4: Read actual database records.
    const [
      updatedInventory,
      updatedRequest,
      savedClaim,
      savedAllocation,
      savedAuditEvent
    ] = await Promise.all([
      getInventoryById(inventory.bundleId),

      getRequestById(request.requestId),

      getClaimById(claimId),

      readRecord(
        TABLES.CLAIM_ALLOCATIONS,
        { allocationId: `${claimId}#1` }
      ),

      readRecord(
        TABLES.AUDIT_EVENTS,
        { eventId: `${claimId}#RESERVED` }
      )
    ]);

    // Step 5: Verify inventory quantities.
    assert.equal(updatedInventory.totalQuantity, 100);
    assert.equal(updatedInventory.availableQuantity, 70);
    assert.equal(updatedInventory.reservedQuantity, 30);
    assert.equal(updatedInventory.inTransitQuantity, 0);
    assert.equal(updatedInventory.deliveredQuantity, 0);
    assert.equal(updatedInventory.version, 2);

    assert.equal(
      isInventoryConsistent(updatedInventory),
      true
    );

    passedChecks.push("Inventory quantities are correct");

    // Step 6: Verify shelter demand.
    assert.equal(updatedRequest.requiredQuantity, 80);
    assert.equal(updatedRequest.remainingQuantity, 50);
    assert.equal(updatedRequest.committedQuantity, 30);
    assert.equal(updatedRequest.deliveredQuantity, 0);
    assert.equal(updatedRequest.version, 2);

    passedChecks.push("Shelter demand is correct");

    // Step 7: Verify claim.
    assert.ok(savedClaim);
    assert.equal(savedClaim.status, "RESERVED");
    assert.equal(savedClaim.quantity, 30);
    assert.equal(savedClaim.volunteerId, volunteerId);
    assert.equal(savedClaim.bundleId, inventory.bundleId);
    assert.equal(savedClaim.requestId, request.requestId);

    passedChecks.push("Claim record is correct");

    // Step 8: Verify allocation.
    assert.ok(savedAllocation);
    assert.equal(savedAllocation.claimId, claimId);
    assert.equal(savedAllocation.requestId, request.requestId);
    assert.equal(savedAllocation.quantity, 30);
    assert.equal(savedAllocation.status, "ACTIVE");

    passedChecks.push("Allocation record is correct");

    // Step 9: Verify audit event.
    assert.ok(savedAuditEvent);
    assert.equal(savedAuditEvent.entityId, claimId);
    assert.equal(savedAuditEvent.eventType, "CLAIM_RESERVED");
    assert.equal(savedAuditEvent.quantity, 30);

    passedChecks.push("Audit event is correct");

    finalState = {
      inventory: {
        total: updatedInventory.totalQuantity,
        available: updatedInventory.availableQuantity,
        reserved: updatedInventory.reservedQuantity,
        inTransit: updatedInventory.inTransitQuantity,
        delivered: updatedInventory.deliveredQuantity
      },
      request: {
        required: updatedRequest.requiredQuantity,
        remaining: updatedRequest.remainingQuantity,
        committed: updatedRequest.committedQuantity,
        delivered: updatedRequest.deliveredQuantity
      },
      claimStatus: savedClaim.status,
      allocationStatus: savedAllocation.status,
      auditEventType: savedAuditEvent.eventType
    };

  } catch (error) {
    console.error("Integration test failed:", error);

    failure = {
      name: error.name,
      message: error.message
    };

  } finally {
    // Delete only records belonging to this test.
    cleanupResults = await Promise.allSettled(
      cleanupTargets.map((target) =>
        docClient.send(new DeleteCommand(target))
      )
    );
  }

  const cleanupSuccessful = cleanupResults.every(
    (result) => result.status === "fulfilled"
  );

  const cleanupFailures = cleanupResults.flatMap(
    (result, index) =>
      result.status === "rejected"
        ? [{
            ...cleanupTargets[index],
            message: result.reason?.message
          }]
        : []
  );

  return {
    success: failure === null && cleanupSuccessful,
    testName: "Single Atomic Reservation Integration Test",
    database: "Amazon DynamoDB",
    testId,
    passedChecks,
    totalPassedChecks: passedChecks.length,
    finalState,
    failure,
    cleanupSuccessful,
    cleanupFailures
  };
}

module.exports.handler = async () => {
  return await runReservationIntegrationTest();
};