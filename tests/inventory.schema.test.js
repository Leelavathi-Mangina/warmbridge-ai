
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createInventorySchema
} = require("../backend/schemas/inventory.schema");

const validInventory = {
  collectionPointId: "CP-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  condition: "GOOD",
  quantity: 100
};

test("accepts valid inventory data", () => {
  const result = createInventorySchema.safeParse(validInventory);

  assert.equal(result.success, true);
});

test("rejects negative quantity", () => {
  const result = createInventorySchema.safeParse({
    ...validInventory,
    quantity: -10
  });

  assert.equal(result.success, false);
});

test("rejects zero quantity", () => {
  const result = createInventorySchema.safeParse({
    ...validInventory,
    quantity: 0
  });

  assert.equal(result.success, false);
});

test("rejects fractional quantity", () => {
  const result = createInventorySchema.safeParse({
    ...validInventory,
    quantity: 2.5
  });

  assert.equal(result.success, false);
});

test("rejects unsupported item type", () => {
  const result = createInventorySchema.safeParse({
    ...validInventory,
    itemType: "SHOES"
  });

  assert.equal(result.success, false);
});

test("rejects client-controlled stock fields", () => {
  const result = createInventorySchema.safeParse({
    ...validInventory,
    availableQuantity: 500
  });

  assert.equal(result.success, false);
});
