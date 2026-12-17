
const { z } = require("zod");

const createClaimSchema = z.strictObject({
  bundleId: z.string().trim().min(1).max(100),

  requestId: z.string().trim().min(1).max(100),

  quantity: z.number().int().positive().max(100000)
});

const idempotencyKeySchema = z.string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

module.exports = {
  createClaimSchema,
  idempotencyKeySchema
};
