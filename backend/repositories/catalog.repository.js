const {
  ScanCommand,
  GetCommand,
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");

const TABLES = require("../config/tables");


// Retrieve all matching records across pages
async function scanAll(
  tableName,
  options = {},
  client = docClient
) {
  const items = [];

  let lastEvaluatedKey;

  do {
    const result = await client.send(
      new ScanCommand({
        ...options,

        TableName: tableName,

        ExclusiveStartKey: lastEvaluatedKey,
      })
    );

    items.push(...(result.Items ?? []));

    lastEvaluatedKey = result.LastEvaluatedKey;

  } while (
    lastEvaluatedKey &&
    Object.keys(lastEvaluatedKey).length > 0
  );

  return items;
}


// Retrieve collection points
async function listCollectionPoints(
  client = docClient
) {
  return scanAll(
    TABLES.COLLECTION_POINTS,
    {
      FilterExpression: "isActive = :active",

      ExpressionAttributeValues: {
        ":active": true,
      },
    },
    client
  );
}


// Retrieve one collection point
async function getCollectionPointById(
  collectionPointId,
  client = docClient
) {
  const result = await client.send(
    new GetCommand({
      TableName: TABLES.COLLECTION_POINTS,

      Key: { collectionPointId },

      ConsistentRead: true,
    })
  );

  return result.Item ?? null;
}


// Retrieve inventory bundles
async function listInventory(
  client = docClient
) {
  return scanAll(
    TABLES.INVENTORY,
    {},
    client
  );
}


// Retrieve active and verified shelters
async function listVerifiedShelters(
  client = docClient
) {
  return scanAll(
    TABLES.SHELTERS,
    {
      FilterExpression:
        "isActive = :active AND verificationStatus = :verified",

      ExpressionAttributeValues: {
        ":active": true,
        ":verified": "VERIFIED",
      },
    },
    client
  );
}


// Retrieve shelters owned by a representative
async function listSheltersByRepresentative(
  userId,
  client = docClient
) {
  return scanAll(
    TABLES.SHELTERS,
    {
      FilterExpression:
        "representativeId = :userId AND isActive = :active AND verificationStatus = :verified",

      ExpressionAttributeValues: {
        ":userId": userId,
        ":active": true,
        ":verified": "VERIFIED",
      },
    },
    client
  );
}


// Retrieve shelter requests
async function listRequests(
  client = docClient
) {
  return scanAll(
    TABLES.REQUESTS,
    {},
    client
  );
}


// Retrieve open requests with remaining demand
async function listOpenRequests(
  client = docClient
) {
  return scanAll(
    TABLES.REQUESTS,
    {
      FilterExpression:
        "#status = :open AND remainingQuantity > :zero",

      ExpressionAttributeNames: {
        "#status": "status",
      },

      ExpressionAttributeValues: {
        ":open": "OPEN",
        ":zero": 0,
      },
    },
    client
  );
}


// Retrieve claims belonging to a volunteer
async function listClaimsByVolunteer(
  volunteerId,
  client = docClient
) {
  return scanAll(
    TABLES.CLAIMS,
    {
      FilterExpression:
        "volunteerId = :volunteerId",

      ExpressionAttributeValues: {
        ":volunteerId": volunteerId,
      },
    },
    client
  );
}


// Retrieve allocations belonging to a claim
async function listAllocationsByClaim(
  claimId,
  client = docClient
) {
  return scanAll(
    TABLES.CLAIM_ALLOCATIONS,
    {
      FilterExpression:
        "claimId = :claimId",

      ExpressionAttributeValues: {
        ":claimId": claimId,
      },
    },
    client
  );
}


module.exports = {
  scanAll,
  listCollectionPoints,
  getCollectionPointById,
  listInventory,
  listVerifiedShelters,
  listSheltersByRepresentative,
  listRequests,
  listOpenRequests,
  listClaimsByVolunteer,
  listAllocationsByClaim,
};