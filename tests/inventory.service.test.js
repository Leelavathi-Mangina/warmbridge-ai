
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createInventoryRecord
} = require("../backend/services/inventory.service");

const {
  isInventoryConsistent
} = require("../backend/utils/inventoryInvariant");

const validInput = {
  collectionPointId: "CP-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  condition: "GOOD",
  quantity: 100
};

test("creates inventory with correct initial stock", () => {
  const inventory = createInventoryRecord(validInput);

  assert.equal(inventory.totalQuantity, 100);
  assert.equal(inventory.availableQuantity, 100);
  assert.equal(inventory.reservedQuantity, 0);
  assert.equal(inventory.inTransitQuantity, 0);
  assert.equal(inventory.deliveredQuantity, 0);
  assert.equal(inventory.version, 1);
});

test("generates distinct bundle IDs", () => {
  const first = createInventoryRecord(validInput);
  const second = createInventoryRecord(validInput);

  assert.notEqual(first.bundleId, second.bundleId);
});

test("generates valid creation and update timestamps", () => {
  const inventory = createInventoryRecord(validInput);

  assert.equal(inventory.createdAt, inventory.updatedAt);
  assert.ok(Number.isFinite(Date.parse(inventory.createdAt)));
});

test("new inventory satisfies the invariant", () => {
  const inventory = createInventoryRecord(validInput);

  assert.equal(isInventoryConsistent(inventory), true);
});

test("accepts consistent reserved inventory", () => {
  const inventory = createInventoryRecord(validInput);

  inventory.availableQuantity = 70;
  inventory.reservedQuantity = 30;

  assert.equal(isInventoryConsistent(inventory), true);
});

test("rejects inconsistent total stock", () => {
  const inventory = createInventoryRecord(validInput);

  inventory.reservedQuantity = 30;

  assert.equal(isInventoryConsistent(inventory), false);
});

test("rejects negative stock even when sum is correct", () => {
  const inventory = createInventoryRecord(validInput);

  inventory.availableQuantity = -10;
  inventory.reservedQuantity = 110;

  assert.equal(isInventoryConsistent(inventory), false);
});

test("rejects invalid input during record creation", () => {
  assert.throws(() => {
    createInventoryRecord({
      ...validInput,
      quantity: -100
    });
  });
});
