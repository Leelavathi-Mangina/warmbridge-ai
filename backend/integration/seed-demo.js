const { PutCommand, GetCommand } = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const COORDINATOR_ID = process.env.DEMO_COORDINATOR_ID;

const SHELTER_REPRESENTATIVE_ID = process.env.DEMO_SHELTER_REPRESENTATIVE_ID;

const collectionPoints = [
  {
    collectionPointId: "CP-001",
    name: "Kukatpally Collection Center",
    address: "Kukatpally, Hyderabad",
    latitude: 17.4948,
    longitude: 78.3996,
  },
  {
    collectionPointId: "CP-002",
    name: "Ameerpet Collection Center",
    address: "Ameerpet, Hyderabad",
    latitude: 17.4375,
    longitude: 78.4483,
  },
  {
    collectionPointId: "CP-003",
    name: "Secunderabad Collection Center",
    address: "Secunderabad, Hyderabad",
    latitude: 17.4399,
    longitude: 78.4983,
  },
];

const shelters = [
  {
    shelterId: "SH-001",
    name: "Hope Shelter",
    address: "Hyderabad - Demo Location A",
    latitude: 17.385,
    longitude: 78.4867,
  },
  {
    shelterId: "SH-002",
    name: "Sunrise Shelter",
    address: "Hyderabad - Demo Location B",
    latitude: 17.41,
    longitude: 78.49,
  },
  {
    shelterId: "SH-003",
    name: "Care Shelter",
    address: "Hyderabad - Demo Location C",
    latitude: 17.39,
    longitude: 78.49,
  },
];

async function insertIfAbsent(tableName, keyName, item) {
  try {
    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: item,
        ConditionExpression: "attribute_not_exists(#pk)",
        ExpressionAttributeNames: {
          "#pk": keyName,
        },
      }),
    );

    return {
      id: item[keyName],
      status: "CREATED",
    };
  } catch (error) {
    if (error.name !== "ConditionalCheckFailedException") {
      throw error;
    }

    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: {
          [keyName]: item[keyName],
        },
        ConsistentRead: true,
      }),
    );

    if (!existing.Item) {
      throw new Error("Existing record could not be verified");
    }

    return {
      id: item[keyName],
      status: "ALREADY_EXISTS",
    };
  }
}

exports.handler = async (event) => {
  if (event?.confirm !== "SEED_DEMO_DATA") {
    return {
      success: false,
      message: "Explicit seed confirmation required",
    };
  }

  if (!COORDINATOR_ID || !SHELTER_REPRESENTATIVE_ID) {
    throw new Error("Demo user IDs are not configured");
  }

  const createdAt = new Date().toISOString();
  const results = [];

  for (const point of collectionPoints) {
    results.push(
      await insertIfAbsent(TABLES.COLLECTION_POINTS, "collectionPointId", {
        ...point,
        coordinatorId: COORDINATOR_ID,
        isActive: true,
        createdAt,
      }),
    );
  }

  for (const shelter of shelters) {
    results.push(
      await insertIfAbsent(TABLES.SHELTERS, "shelterId", {
        ...shelter,
        representativeId: SHELTER_REPRESENTATIVE_ID,
        verificationStatus: "VERIFIED",
        isActive: true,
        createdAt,
      }),
    );
  }

  return {
    success: true,
    total: results.length,
    created: results.filter((result) => result.status === "CREATED").length,
    skipped: results.filter((result) => result.status === "ALREADY_EXISTS")
      .length,
    results,
  };
};
