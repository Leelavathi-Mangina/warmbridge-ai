
const { z } = require("zod");

const deliverySchema = z.strictObject({

    claimId: z.string()
        .trim()
        .min(1)
        .max(100),

    allocationId: z.string()
        .trim()
        .min(1)
        .max(200),

    quantity: z.number()
        .int()
        .positive()
        .max(100000)

});

module.exports = {
    deliverySchema
};
