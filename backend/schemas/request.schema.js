
const { z } = require("zod");

const {
  ITEM_TYPES,
  SIZE_CATEGORIES
} = require("../constants/inventory");

const {
  URGENCY_LEVELS
} = require("../constants/request");

const createRequestSchema = z.strictObject({
  shelterId: z.string().trim().min(1).max(100),

  itemType: z.enum(Object.values(ITEM_TYPES)),

  sizeCategory: z.enum(Object.values(SIZE_CATEGORIES)),

  requiredQuantity: z.number().int().positive().max(100000),

  urgency: z.enum(Object.values(URGENCY_LEVELS)),

  notes: z.string().trim().max(500).optional()
});

module.exports = {
  createRequestSchema
};
