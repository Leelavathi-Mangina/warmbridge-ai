
const { z } = require("zod");

const demandUpdateSchema = z.strictObject({
    requestId: z.string().trim().min(1).max(100),

    requiredQuantity: z.number()
        .int()
        .min(0)
        .max(100000),

    expectedVersion: z.number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
});

module.exports = {
    demandUpdateSchema
};
