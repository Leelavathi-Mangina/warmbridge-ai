
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  saveInventory,
  getInventoryById
} = require("../backend/repositories/inventory.repository");

const {
  createInventoryRecord
} = require("../backend/services/inventory.service");

const TABLES = require("../backend/config/tables");

const validInput = {
  collectionPointId: "CP-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  condition: "GOOD",
  quantity: 100
};

test("sends correct conditional inventory write", async () => {
  const inventory = createInventoryRecord(validInput);

  const mockClient = {
    send: async (command) => {
      assert.equal(
        command.constructor.name,
        "PutCommand"
      );

      assert.equal(
        command.input.TableName,
        TABLES.INVENTORY
      );

      assert.deepEqual(
        command.input.Item,
        inventory
      );

      assert.equal(
        command.input.ConditionExpression,
        "attribute_not_exists(bundleId)"
      );

      return {};
    }
  };

  const result = await saveInventory(
    inventory,
    mockClient
  );

  assert.deepEqual(result, inventory);
});

test("rejects inconsistent inventory before database write", async () => {
  const inventory = createInventoryRecord(validInput);

  inventory.availableQuantity = 200;

  let databaseCalled = false;

  const mockClient = {
    send: async () => {
      databaseCalled = true;
    }
  };

  await assert.rejects(
    () => saveInventory(inventory, mockClient),
    /Inventory consistency violation/
  );

  assert.equal(databaseCalled, false);
});

test("retrieves inventory using its partition key", async () => {
  const inventory = createInventoryRecord(validInput);

  const mockClient = {
    send: async (command) => {
      assert.equal(
        command.constructor.name,
        "GetCommand"
      );

      assert.equal(
        command.input.TableName,
        TABLES.INVENTORY
      );

      assert.deepEqual(command.input.Key, {
        bundleId: inventory.bundleId
      });

      assert.equal(
        command.input.ConsistentRead,
        true
      );

      return { Item: inventory };
    }
  };

  const result = await getInventoryById(
    inventory.bundleId,
    mockClient
  );

  assert.deepEqual(result, inventory);
});

test("returns null when inventory does not exist", async () => {
  const mockClient = {
    send: async () => ({})
  };

  const result = await getInventoryById(
    "NON-EXISTENT-ID",
    mockClient
  );

  assert.equal(result, null);
});

test("propagates database write failures", async () => {
  const inventory = createInventoryRecord(validInput);

  const mockClient = {
    send: async () => {
      throw new Error("Database write failed");
    }
  };

  await assert.rejects(
    () => saveInventory(inventory, mockClient),
    /Database write failed/
  );
});
