const { TransactWriteCommand } = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const { CLAIM_STATUS } = require("../constants/claim");

const { GetCommand } = require("@aws-sdk/lib-dynamodb");

const { REQUEST_STATUS } = require("../constants/request");

const { ALLOCATION_STATUS } = require("../constants/allocation");

// Atomically move reserved stock into transit
async function pickupClaimAtomically(
  claim,
  inventory,
  currentTime,
  client = docClient,
) {
  const now = currentTime.toISOString();

  const quantity = claim.quantity;

  // Prepare updated claim
  const updatedClaim = {
    ...claim,
    status: CLAIM_STATUS.IN_TRANSIT,
    pickedUpAt: now,
    updatedAt: now,
    version: claim.version + 1,
  };

  // Prepare pickup audit event
  const auditEvent = {
    eventId: `${claim.claimId}#PICKED_UP`,
    entityId: claim.claimId,
    entityType: "CLAIM",
    eventType: "CLAIM_PICKED_UP",
    performedBy: claim.volunteerId,
    bundleId: claim.bundleId,
    requestId: claim.requestId,
    quantity,
    previousStatus: CLAIM_STATUS.RESERVED,
    newStatus: CLAIM_STATUS.IN_TRANSIT,
    operationId: `${claim.claimId}#PICKUP`,
    timestamp: now,
  };

  const command = new TransactWriteCommand({
    TransactItems: [
      // OPERATION 1: Update inventory
      {
        Update: {
          TableName: TABLES.INVENTORY,

          Key: {
            bundleId: claim.bundleId,
          },

          UpdateExpression:
            "SET reservedQuantity = reservedQuantity - :q, " +
            "inTransitQuantity = inTransitQuantity + :q, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(bundleId) AND " +
            "reservedQuantity >= :q AND " +
            "#version = :expectedVersion",

          ExpressionAttributeNames: {
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":q": quantity,
            ":one": 1,
            ":now": now,
            ":expectedVersion": inventory.version,
          },
        },
      },

      // OPERATION 2: Update claim
      {
        Update: {
          TableName: TABLES.CLAIMS,

          Key: {
            claimId: claim.claimId,
          },

          UpdateExpression:
            "SET #status = :inTransit, " +
            "pickedUpAt = :now, " +
            "updatedAt = :now, " +
            "#version = #version + :one",

          ConditionExpression:
            "attribute_exists(claimId) AND " +
            "#status = :reserved AND " +
            "#version = :expectedVersion AND " +
            "volunteerId = :volunteerId AND " +
            "expiresAt > :now",

          ExpressionAttributeNames: {
            "#status": "status",
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":inTransit": CLAIM_STATUS.IN_TRANSIT,
            ":reserved": CLAIM_STATUS.RESERVED,
            ":expectedVersion": claim.version,
            ":volunteerId": claim.volunteerId,
            ":now": now,
            ":one": 1,
          },
        },
      },

      // OPERATION 3: Create audit event
      {
        Put: {
          TableName: TABLES.AUDIT_EVENTS,

          Item: auditEvent,

          ConditionExpression: "attribute_not_exists(eventId)",
        },
      },
    ],
  });

  await client.send(command);

  return updatedClaim;
}

// Retrieve allocation using a strongly consistent read
async function getAllocationById(allocationId, client = docClient) {
  const result = await client.send(
    new GetCommand({
      TableName: TABLES.CLAIM_ALLOCATIONS,
      Key: { allocationId },
      ConsistentRead: true,
    }),
  );

  return result.Item ?? null;
}

async function releaseClaimAtomically(
  claim,
  inventory,
  request,
  allocation,
  targetStatus,
  performedBy,
  currentTime,
  client = docClient,
) {
  if (
    targetStatus !== CLAIM_STATUS.CANCELLED &&
    targetStatus !== CLAIM_STATUS.EXPIRED
  ) {
    throw new Error("Invalid release target status");
  }

  const now = currentTime.toISOString();
  const quantity = claim.quantity;

  const isExpiry = targetStatus === CLAIM_STATUS.EXPIRED;

  // Recalculate demand using the latest request state
  const newCommittedQuantity = request.committedQuantity - quantity;

  if (newCommittedQuantity < 0) {
    throw new Error("Invalid remaining commitment");
  }

  const newRemainingQuantity =
    request.status === REQUEST_STATUS.CANCELLED
      ? 0
      : Math.max(
          0,
          request.requiredQuantity -
            request.deliveredQuantity -
            newCommittedQuantity,
        );

  // Prepare updated claim
  const updatedClaim = {
    ...claim,
    status: targetStatus,
    releasedAt: now,
    updatedAt: now,
    version: claim.version + 1,
  };

  // Prepare deterministic audit event
  const auditEvent = {
    eventId: `${claim.claimId}#${targetStatus}`,
    entityId: claim.claimId,
    entityType: "CLAIM",
    eventType: `CLAIM_${targetStatus}`,
    performedBy,
    bundleId: claim.bundleId,
    requestId: request.requestId,
    quantity,
    previousStatus: CLAIM_STATUS.RESERVED,
    newStatus: targetStatus,
    operationId: `${claim.claimId}#${targetStatus}`,
    timestamp: now,
  };

  // Expiry requires the deadline to have passed
  let claimCondition =
    "attribute_exists(claimId) AND " +
    "#status = :reserved AND " +
    "#version = :expectedVersion AND " +
    "volunteerId = :volunteerId";

  if (isExpiry) {
    claimCondition += " AND expiresAt <= :now";
  }

  const command = new TransactWriteCommand({
    TransactItems: [
      // OPERATION 1: Release reserved inventory
      {
        Update: {
          TableName: TABLES.INVENTORY,

          Key: {
            bundleId: claim.bundleId,
          },

          UpdateExpression:
            "SET availableQuantity = availableQuantity + :q, " +
            "reservedQuantity = reservedQuantity - :q, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(bundleId) AND " +
            "reservedQuantity >= :q AND " +
            "#version = :expectedVersion",

          ExpressionAttributeNames: {
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":q": quantity,
            ":one": 1,
            ":now": now,
            ":expectedVersion": inventory.version,
          },
        },
      },

      // OPERATION 2: Release shelter commitment
      {
        Update: {
          TableName: TABLES.REQUESTS,

          Key: {
            requestId: request.requestId,
          },

          UpdateExpression:
            "SET committedQuantity = committedQuantity - :q, " +
            "remainingQuantity = :remaining, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(requestId) AND " +
            "committedQuantity >= :q AND " +
            "#version = :expectedVersion",

          ExpressionAttributeNames: {
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":q": quantity,
            ":remaining": newRemainingQuantity,
            ":one": 1,
            ":now": now,
            ":expectedVersion": request.version,
          },
        },
      },

      // OPERATION 3: Change claim status
      {
        Update: {
          TableName: TABLES.CLAIMS,

          Key: {
            claimId: claim.claimId,
          },

          UpdateExpression:
            "SET #status = :targetStatus, " +
            "releasedAt = :now, " +
            "updatedAt = :now, " +
            "#version = #version + :one",

          ConditionExpression: claimCondition,

          ExpressionAttributeNames: {
            "#status": "status",
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":targetStatus": targetStatus,
            ":reserved": CLAIM_STATUS.RESERVED,
            ":volunteerId": claim.volunteerId,
            ":expectedVersion": claim.version,
            ":now": now,
            ":one": 1,
          },
        },
      },

      // OPERATION 4: Cancel initial allocation
      {
        Update: {
          TableName: TABLES.CLAIM_ALLOCATIONS,

          Key: {
            allocationId: allocation.allocationId,
          },

          UpdateExpression:
            "SET #status = :cancelled, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(allocationId) AND " +
            "#status = :active AND " +
            "#version = :expectedVersion AND " +
            "claimId = :claimId AND " +
            "requestId = :requestId AND " +
            "quantity = :q AND " +
            "deliveredQuantity = :zero",

          ExpressionAttributeNames: {
            "#status": "status",
            "#version": "version",
          },

          ExpressionAttributeValues: {
            ":cancelled": ALLOCATION_STATUS.CANCELLED,
            ":active": ALLOCATION_STATUS.ACTIVE,
            ":expectedVersion": allocation.version,
            ":claimId": claim.claimId,
            ":requestId": request.requestId,
            ":q": quantity,
            ":zero": 0,
            ":one": 1,
            ":now": now,
          },
        },
      },

      // OPERATION 5: Record release event
      {
        Put: {
          TableName: TABLES.AUDIT_EVENTS,

          Item: auditEvent,

          ConditionExpression: "attribute_not_exists(eventId)",
        },
      },
    ],
  });

  await client.send(command);

  return updatedClaim;
}

module.exports = {
  pickupClaimAtomically,
  getAllocationById,
  releaseClaimAtomically,
};
