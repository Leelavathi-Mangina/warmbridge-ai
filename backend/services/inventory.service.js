
const { randomUUID } = require("node:crypto");

const {
  createInventorySchema
} = require("../schemas/inventory.schema");

const {
  isInventoryConsistent
} = require("../utils/inventoryInvariant");

function createInventoryRecord(input) {
  const data = createInventorySchema.parse(input);

  const now = new Date().toISOString();

  const inventory = {
    bundleId: randomUUID(),

    collectionPointId: data.collectionPointId,
    itemType: data.itemType,
    sizeCategory: data.sizeCategory,
    condition: data.condition,

    totalQuantity: data.quantity,
    availableQuantity: data.quantity,
    reservedQuantity: 0,
    inTransitQuantity: 0,
    deliveredQuantity: 0,

    version: 1,

    createdAt: now,
    updatedAt: now
  };

  if (!isInventoryConsistent(inventory)) {
    throw new Error("Inventory consistency violation");
  }

  return inventory;
}

module.exports = {
  createInventoryRecord
};
