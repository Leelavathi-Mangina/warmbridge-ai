
const { z } = require("zod");

const versionSchema = z.number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER);

const reallocationSchema = z.strictObject({

    claimId:
        z.string().trim().min(1).max(100),

    sourceAllocationId:
        z.string().trim().min(1).max(200),

    destinationRequestId:
        z.string().trim().min(1).max(100),

    quantity:
        z.number().int().positive().max(100000),

    expectedClaimVersion:
        versionSchema,

    expectedAllocationVersion:
        versionSchema,

    expectedSourceVersion:
        versionSchema,

    expectedDestinationVersion:
        versionSchema
});

module.exports = {
    reallocationSchema
};
