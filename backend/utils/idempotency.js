
const { createHash } = require("node:crypto");

const {
  idempotencyKeySchema
} = require("../schemas/claim.schema");

function generateClaimId(volunteerId, idempotencyKey) {
  const key = idempotencyKeySchema.parse(idempotencyKey);

  return createHash("sha256")
    .update(JSON.stringify([
      "CREATE_CLAIM",
      volunteerId,
      key
    ]))
    .digest("hex");
}

function generateClaimFingerprint(input) {
  return createHash("sha256")
    .update(JSON.stringify([
      input.bundleId,
      input.requestId,
      input.quantity
    ]))
    .digest("hex");
}

module.exports = {
  generateClaimId,
  generateClaimFingerprint
};
