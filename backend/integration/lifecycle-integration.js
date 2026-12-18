const assert = require("node:assert/strict");

const { randomUUID } = require("node:crypto");

const { performance } = require("node:perf_hooks");

const {
  PutCommand,
  GetCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");

const TABLES = require("../config/tables");

const { createInventoryRecord } = require("../services/inventory.service");

const {
  saveInventory,
  getInventoryById,
} = require("../repositories/inventory.repository");

const { createRequestRecord } = require("../services/request.service");

const {
  saveRequest,
  getRequestById,
} = require("../repositories/request.repository");

const { reserveClaim } = require("../services/reservation.service");

const { getClaimById } = require("../repositories/claim.repository");

const { pickupClaim } = require("../services/claimLifecycle.service");

const {
  getAllocationById,
} = require("../repositories/claimLifecycle.repository");

const { updateShelterDemand } = require("../services/demandUpdate.service");

const {
  getReallocationOptions,
  confirmReallocation,
} = require("../services/reallocation.service");

const {
  generateReallocationOperationId,
} = require("../repositories/reallocation.repository");

const { confirmDelivery } = require("../services/delivery.service");

const {
  generateDeliveryOperationId,
} = require("../repositories/delivery.repository");

const { generateClaimId } = require("../utils/idempotency");

const { isInventoryConsistent } = require("../utils/inventoryInvariant");

// Lambda integration test handler

exports.handler = async () => {
  const testId = randomUUID();

  const startedAt = performance.now();

  const checks = [];

  const cleanupRecords = [];

  const stockHistory = [];

  let failure = null;

  let finalState = null;

  // Register exact records for safe cleanup

  function registerCleanup(tableName, key) {
    cleanupRecords.push({
      tableName,
      key,
    });
  }

  // Execute and record assertion

  function check(name, condition) {
    checks.push({
      name,
      passed: Boolean(condition),
    });

    assert.ok(condition, name);
  }

  // Retrieve a strongly consistent record

  async function getRecord(tableName, key) {
    const response = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: key,
        ConsistentRead: true,
      }),
    );

    return response.Item ?? null;
  }

  // Verify physical inventory at every stage

  async function verifyStock(
    stage,
    bundleId,
    available,
    reserved,
    inTransit,
    delivered,
  ) {
    const inventory = await getInventoryById(bundleId);

    check(`${stage}: inventory invariant`, isInventoryConsistent(inventory));

    check(
      `${stage}: expected stock quantities`,

      inventory.totalQuantity === 100 &&
        inventory.availableQuantity === available &&
        inventory.reservedQuantity === reserved &&
        inventory.inTransitQuantity === inTransit &&
        inventory.deliveredQuantity === delivered,
    );

    stockHistory.push({
      stage,
      total: inventory.totalQuantity,
      available: inventory.availableQuantity,
      reserved: inventory.reservedQuantity,
      inTransit: inventory.inTransitQuantity,
      delivered: inventory.deliveredQuantity,
      version: inventory.version,
    });

    return inventory;
  }

  try {
    const volunteerId = `test-volunteer-${testId}`;

    const coordinatorId = `test-coordinator-${testId}`;

    // STEP 1: Create isolated test shelters

    const shelters = [
      {
        shelterId: `test-A-${testId}`,
        name: "Integration Shelter A",
        latitude: 17.385,
        longitude: 78.4867,
      },

      {
        shelterId: `test-B-${testId}`,
        name: "Integration Shelter B",
        latitude: 17.41,
        longitude: 78.49,
      },

      {
        shelterId: `test-C-${testId}`,
        name: "Integration Shelter C",
        latitude: 17.39,
        longitude: 78.49,
      },
    ].map((shelter) => ({
      ...shelter,

      isActive: true,

      verificationStatus: "VERIFIED",

      testId,
    }));

    for (const shelter of shelters) {
      registerCleanup(TABLES.SHELTERS, { shelterId: shelter.shelterId });

      await docClient.send(
        new PutCommand({
          TableName: TABLES.SHELTERS,

          Item: shelter,

          ConditionExpression: "attribute_not_exists(shelterId)",
        }),
      );
    }

    // STEP 2: Create inventory

    const inventory = createInventoryRecord({
      collectionPointId: `test-point-${testId}`,

      itemType: "BLANKET",

      sizeCategory: "GENERAL",

      condition: "GOOD",

      quantity: 100,
    });

    registerCleanup(TABLES.INVENTORY, { bundleId: inventory.bundleId });

    await saveInventory(inventory);

    // STEP 3: Create three shelter requests

    const requests = [
      createRequestRecord({
        shelterId: shelters[0].shelterId,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 30,
        urgency: "HIGH",
      }),

      createRequestRecord({
        shelterId: shelters[1].shelterId,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 15,
        urgency: "HIGH",
      }),

      createRequestRecord({
        shelterId: shelters[2].shelterId,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 20,
        urgency: "MEDIUM",
      }),
    ];

    for (const request of requests) {
      registerCleanup(TABLES.REQUESTS, { requestId: request.requestId });

      await saveRequest(request);
    }

    const [requestA, requestB, requestC] = requests;

    await verifyStock("INITIAL", inventory.bundleId, 100, 0, 0, 0);

    // STEP 4: Reserve 30 blankets for Shelter A

    const reservationKey = randomUUID();

    const claimId = generateClaimId(volunteerId, reservationKey);

    const sourceAllocationId = `${claimId}#1`;

    registerCleanup(TABLES.CLAIMS, { claimId });

    registerCleanup(TABLES.CLAIM_ALLOCATIONS, {
      allocationId: sourceAllocationId,
    });

    registerCleanup(TABLES.AUDIT_EVENTS, { eventId: `${claimId}#RESERVED` });

    const reservation = await reserveClaim(
      {
        bundleId: inventory.bundleId,
        requestId: requestA.requestId,
        quantity: 30,
      },
      volunteerId,
      reservationKey,
    );

    check(
      "Reservation created successfully",

      reservation.claim.status === "RESERVED" &&
        reservation.claim.quantity === 30 &&
        reservation.replayed === false,
    );

    await verifyStock("RESERVED", inventory.bundleId, 70, 30, 0, 0);

    // STEP 5: Confirm physical pickup

    registerCleanup(TABLES.AUDIT_EVENTS, { eventId: `${claimId}#PICKED_UP` });

    await pickupClaim(claimId, volunteerId);

    const pickedUpClaim = await getClaimById(claimId);

    check(
      "Claim transitioned to IN_TRANSIT",

      pickedUpClaim.status === "IN_TRANSIT",
    );

    await verifyStock("PICKED_UP", inventory.bundleId, 70, 0, 30, 0);

    // STEP 6: Shelter A reduces demand from 30 to 10

    const currentRequestA = await getRequestById(requestA.requestId);

    const demandUpdate = await updateShelterDemand(
      {
        requestId: requestA.requestId,

        requiredQuantity: 10,

        expectedVersion: currentRequestA.version,
      },
      {
        userId: coordinatorId,

        role: "COORDINATOR",
      },
    );

    registerCleanup(TABLES.AUDIT_EVENTS, {
      eventId: `DEMAND_UPDATE#${demandUpdate.operationId}`,
    });

    check(
      "Demand reduction detects 20 excess blankets",

      demandUpdate.request.requiredQuantity === 10 &&
        demandUpdate.excessCommitment === 20 &&
        demandUpdate.reallocationRequired === true,
    );

    await verifyStock("DEMAND_REDUCED", inventory.bundleId, 70, 0, 30, 0);

    // STEP 7: Generate recommendations from current data

    async function loadPlan() {
      const candidates = await Promise.all(
        [
          {
            requestId: requestB.requestId,
            shelter: shelters[1],
          },
          {
            requestId: requestC.requestId,
            shelter: shelters[2],
          },
        ].map(async (candidate) => ({
          request: await getRequestById(candidate.requestId),

          shelter: candidate.shelter,
        })),
      );

      return getReallocationOptions(
        {
          claimId,

          sourceAllocationId,
        },
        volunteerId,
        candidates,
      );
    }

    const firstPlan = await loadPlan();

    check(
      "Greedy planner proposes 15 to B and 5 to C",

      firstPlan.transferableQuantity === 20 &&
        firstPlan.recommendations.length === 2 &&
        firstPlan.recommendations[0].destinationRequestId ===
          requestB.requestId &&
        firstPlan.recommendations[0].quantity === 15 &&
        firstPlan.recommendations[1].destinationRequestId ===
          requestC.requestId &&
        firstPlan.recommendations[1].quantity === 5,
    );

    // STEP 8: Confirm one destination transfer

    async function executeTransfer(plan, recommendation) {
      const key = randomUUID();

      const operationId = generateReallocationOperationId(volunteerId, key);

      const destinationAllocationId = `${claimId}#R#${operationId}`;

      registerCleanup(TABLES.CLAIM_ALLOCATIONS, {
        allocationId: destinationAllocationId,
      });

      registerCleanup(TABLES.AUDIT_EVENTS, {
        eventId: `REALLOCATION#${operationId}`,
      });

      const input = {
        claimId,

        sourceAllocationId,

        destinationRequestId: recommendation.destinationRequestId,

        quantity: recommendation.quantity,

        expectedClaimVersion: plan.expectedClaimVersion,

        expectedAllocationVersion: plan.expectedAllocationVersion,

        expectedSourceVersion: plan.expectedSourceVersion,

        expectedDestinationVersion: recommendation.expectedDestinationVersion,
      };

      const response = await confirmReallocation(input, volunteerId, key);

      return {
        response,
        input,
        key,
      };
    }

    const transferB = await executeTransfer(
      firstPlan,
      firstPlan.recommendations[0],
    );

    check(
      "Atomic transfer of 15 blankets to B",

      transferB.response.reallocation.transferredQuantity === 15,
    );

    await verifyStock("REALLOCATED_TO_B", inventory.bundleId, 70, 0, 30, 0);

    // STEP 9: Verify duplicate transfer is harmless

    const replayB = await confirmReallocation(
      transferB.input,
      volunteerId,
      transferB.key,
    );

    check(
      "Duplicate transfer returns original result",

      replayB.replayed === true &&
        replayB.reallocation.destinationAllocationId ===
          transferB.response.reallocation.destinationAllocationId,
    );

    // STEP 10: Reject stale recommendation

    const staleInput = {
      ...transferB.input,

      destinationRequestId: requestC.requestId,

      quantity: 5,

      expectedDestinationVersion:
        firstPlan.recommendations[1].expectedDestinationVersion,
    };

    let staleRejected = false;

    try {
      await confirmReallocation(staleInput, volunteerId, randomUUID());
    } catch (error) {
      if (
        error.statusCode === 409 &&
        error.code === "STALE_REALLOCATION_PLAN"
      ) {
        staleRejected = true;
      } else {
        throw error;
      }
    }

    check("Stale reallocation recommendation rejected", staleRejected);

    // STEP 11: Refresh and transfer remaining 5

    const refreshedPlan = await loadPlan();

    check(
      "Refreshed planner identifies remaining excess",

      refreshedPlan.transferableQuantity === 5 &&
        refreshedPlan.recommendations.length === 1 &&
        refreshedPlan.recommendations[0].destinationRequestId ===
          requestC.requestId,
    );

    const transferC = await executeTransfer(
      refreshedPlan,
      refreshedPlan.recommendations[0],
    );

    check(
      "Atomic transfer of remaining 5 blankets to C",

      transferC.response.reallocation.transferredQuantity === 5,
    );

    await verifyStock("REALLOCATED_TO_C", inventory.bundleId, 70, 0, 30, 0);

    // STEP 12: Verify allocation conservation

    const allocationIds = [
      sourceAllocationId,

      transferB.response.reallocation.destinationAllocationId,

      transferC.response.reallocation.destinationAllocationId,
    ];

    const allocationsBeforeDelivery = await Promise.all(
      allocationIds.map((id) => getAllocationById(id)),
    );

    check(
      "Split allocations contain exactly 10, 15 and 5",

      allocationsBeforeDelivery[0].quantity === 10 &&
        allocationsBeforeDelivery[1].quantity === 15 &&
        allocationsBeforeDelivery[2].quantity === 5 &&
        allocationsBeforeDelivery.reduce(
          (sum, item) => sum + item.quantity,
          0,
        ) === 30,
    );

    // STEP 13: Deliver resources to each shelter

    const deliveryQuantities = [10, 15, 5];

    let totalDelivered = 0;

    for (let i = 0; i < allocationIds.length; i++) {
      const key = randomUUID();

      const operationId = generateDeliveryOperationId(volunteerId, key);

      registerCleanup(TABLES.AUDIT_EVENTS, {
        eventId: `DELIVERY#${operationId}`,
      });

      const delivery = await confirmDelivery(
        {
          claimId,

          allocationId: allocationIds[i],

          quantity: deliveryQuantities[i],
        },
        volunteerId,
        key,
      );

      totalDelivered += deliveryQuantities[i];

      check(
        `Delivery ${i + 1}: correct quantity`,

        delivery.delivery.deliveredQuantity === deliveryQuantities[i],
      );

      await verifyStock(
        `DELIVERY_${i + 1}`,
        inventory.bundleId,
        70,
        0,
        30 - totalDelivered,
        totalDelivered,
      );
    }

    // STEP 14: Verify final database state

    const finalClaim = await getClaimById(claimId);

    const finalRequests = await Promise.all(
      requests.map((request) => getRequestById(request.requestId)),
    );

    const finalAllocations = await Promise.all(
      allocationIds.map((id) => getAllocationById(id)),
    );

    const finalInventory = await getInventoryById(inventory.bundleId);

    check(
      "Claim is completely delivered",

      finalClaim.status === "DELIVERED" && finalClaim.deliveredQuantity === 30,
    );

    check(
      "All three allocations are delivered",

      finalAllocations.every(
        (allocation) =>
          allocation.status === "DELIVERED" &&
          allocation.quantity === allocation.deliveredQuantity,
      ),
    );

    check(
      "Shelter A receives exactly 10 blankets",

      finalRequests[0].deliveredQuantity === 10 &&
        finalRequests[0].committedQuantity === 0 &&
        finalRequests[0].remainingQuantity === 0 &&
        finalRequests[0].status === "FULFILLED",
    );

    check(
      "Shelter B receives exactly 15 blankets",

      finalRequests[1].deliveredQuantity === 15 &&
        finalRequests[1].committedQuantity === 0 &&
        finalRequests[1].remainingQuantity === 0 &&
        finalRequests[1].status === "FULFILLED",
    );

    check(
      "Shelter C receives 5 and still needs 15",

      finalRequests[2].deliveredQuantity === 5 &&
        finalRequests[2].committedQuantity === 0 &&
        finalRequests[2].remainingQuantity === 15 &&
        finalRequests[2].status === "OPEN",
    );

    check(
      "Final physical stock remains consistent",

      isInventoryConsistent(finalInventory) &&
        finalInventory.availableQuantity === 70 &&
        finalInventory.reservedQuantity === 0 &&
        finalInventory.inTransitQuantity === 0 &&
        finalInventory.deliveredQuantity === 30,
    );

    // STEP 15: Verify persisted audit evidence

    const knownAuditRecords = cleanupRecords.filter(
      (record) => record.tableName === TABLES.AUDIT_EVENTS,
    );

    const auditEvents = await Promise.all(
      knownAuditRecords.map((record) =>
        getRecord(record.tableName, record.key),
      ),
    );

    check(
      "All known lifecycle audit events exist",

      auditEvents.every((event) => event !== null),
    );

    finalState = {
      inventory: finalInventory,

      claim: {
        claimId,
        quantity: finalClaim.quantity,
        deliveredQuantity: finalClaim.deliveredQuantity,
        status: finalClaim.status,
      },

      shelters: finalRequests.map((request, i) => ({
        name: shelters[i].name,

        required: request.requiredQuantity,

        committed: request.committedQuantity,

        delivered: request.deliveredQuantity,

        remaining: request.remainingQuantity,

        status: request.status,
      })),

      allocations: finalAllocations.map((item) => ({
        quantity: item.quantity,

        delivered: item.deliveredQuantity,

        status: item.status,
      })),
    };
  } catch (error) {
    failure = {
      name: error.name,

      message: error.message,

      code: error.code ?? null,

      cancellationReasons: error.CancellationReasons ?? null,
    };
  }

  // Clean up only records belonging to this test

  const cleanupResults = await Promise.allSettled(
    cleanupRecords.map((record) =>
      docClient.send(
        new DeleteCommand({
          TableName: record.tableName,

          Key: record.key,
        }),
      ),
    ),
  );

  const cleanupFailures = cleanupResults.filter(
    (result) => result.status === "rejected",
  ).length;

  return {
    success: failure === null && cleanupFailures === 0,

    testId,

    testName: "WarmBridge combined lifecycle integration",

    totalChecks: checks.length,

    passedChecks: checks.filter((item) => item.passed).length,

    failedChecks: checks.filter((item) => !item.passed).length,

    durationMs: Number((performance.now() - startedAt).toFixed(2)),

    checks,

    stockHistory,

    finalState,

    failure,

    cleanup: {
      attempted: cleanupRecords.length,

      failed: cleanupFailures,

      successful: cleanupFailures === 0,
    },
  };
};
