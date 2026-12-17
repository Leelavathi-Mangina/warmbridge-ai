
const {
  GetCommand,
  TransactWriteCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
  REQUEST_STATUS
} = require("../constants/request");

async function getClaimById(
  claimId,
  client = docClient
) {
  const command = new GetCommand({
    TableName: TABLES.CLAIMS,

    Key: {
      claimId
    },

    ConsistentRead: true
  });

  const result = await client.send(command);

  return result.Item ?? null;
}

async function reserveClaimAtomically(
  records,
  inventory,
  request,
  client = docClient
) {
  const {
    claim,
    allocation,
    auditEvent
  } = records;

  const quantity = claim.quantity;
  const now = claim.createdAt;

  const command = new TransactWriteCommand({
    TransactItems: [
      // 1. Reserve available inventory
      {
        Update: {
          TableName: TABLES.INVENTORY,

          Key: {
            bundleId: claim.bundleId
          },

          UpdateExpression:
            "SET availableQuantity = availableQuantity - :q, " +
            "reservedQuantity = reservedQuantity + :q, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(bundleId) AND " +
            "availableQuantity >= :q AND " +
            "#version = :expectedVersion",

          ExpressionAttributeNames: {
            "#version": "version"
          },

          ExpressionAttributeValues: {
            ":q": quantity,
            ":one": 1,
            ":now": now,
            ":expectedVersion": inventory.version
          }
        }
      },

      // 2. Commit shelter demand
      {
        Update: {
          TableName: TABLES.REQUESTS,

          Key: {
            requestId: claim.requestId
          },

          UpdateExpression:
            "SET remainingQuantity = remainingQuantity - :q, " +
            "committedQuantity = committedQuantity + :q, " +
            "#version = #version + :one, " +
            "updatedAt = :now",

          ConditionExpression:
            "attribute_exists(requestId) AND " +
            "remainingQuantity >= :q AND " +
            "#status = :open AND " +
            "#version = :expectedVersion",

          ExpressionAttributeNames: {
            "#status": "status",
            "#version": "version"
          },

          ExpressionAttributeValues: {
            ":q": quantity,
            ":one": 1,
            ":now": now,
            ":open": REQUEST_STATUS.OPEN,
            ":expectedVersion": request.version
          }
        }
      },

      // 3. Create unique volunteer claim
      {
        Put: {
          TableName: TABLES.CLAIMS,

          Item: claim,

          ConditionExpression:
            "attribute_not_exists(claimId)"
        }
      },

      // 4. Create initial delivery allocation
      {
        Put: {
          TableName: TABLES.CLAIM_ALLOCATIONS,

          Item: allocation,

          ConditionExpression:
            "attribute_not_exists(allocationId)"
        }
      },

      // 5. Create reservation audit event
      {
        Put: {
          TableName: TABLES.AUDIT_EVENTS,

          Item: auditEvent,

          ConditionExpression:
            "attribute_not_exists(eventId)"
        }
      }
    ]
  });

  await client.send(command);

  return claim;
}

module.exports = {
  getClaimById,
  reserveClaimAtomically
};
