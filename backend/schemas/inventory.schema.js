
const { z } = require("zod");

const {
  ITEM_TYPES,
  SIZE_CATEGORIES,
  ITEM_CONDITIONS
} = require("../constants/inventory");

const createInventorySchema = z.strictObject({
  collectionPointId: z.string().trim().min(1).max(100),

  itemType: z.enum(Object.values(ITEM_TYPES)),

  sizeCategory: z.enum(Object.values(SIZE_CATEGORIES)),

  condition: z.enum(Object.values(ITEM_CONDITIONS)),

  quantity: z.number().int().positive().max(100000)
});

module.exports = {
  createInventorySchema
};
