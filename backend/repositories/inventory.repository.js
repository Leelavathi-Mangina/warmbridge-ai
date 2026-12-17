
const {
  PutCommand,
  GetCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
  isInventoryConsistent
} = require("../utils/inventoryInvariant");

async function saveInventory(inventory, client = docClient) {
  if (!isInventoryConsistent(inventory)) {
    throw new Error("Inventory consistency violation");
  }

  const command = new PutCommand({
    TableName: TABLES.INVENTORY,

    Item: inventory,

    ConditionExpression: "attribute_not_exists(bundleId)"
  });

  await client.send(command);

  return inventory;
}

async function getInventoryById(bundleId, client = docClient) {
  const command = new GetCommand({
    TableName: TABLES.INVENTORY,

    Key: {
      bundleId
    },

    ConsistentRead: true
  });

  const result = await client.send(command);

  return result.Item ?? null;
}

module.exports = {
  saveInventory,
  getInventoryById
};
