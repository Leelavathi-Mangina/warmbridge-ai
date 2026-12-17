
const {
  createClaimSchema,
  idempotencyKeySchema
} = require("../schemas/claim.schema");

const {
  CLAIM_STATUS,
  RESERVATION_DURATION_MINUTES
} = require("../constants/claim");

const {
  ALLOCATION_STATUS
} = require("../constants/allocation");

const {
  generateClaimId,
  generateClaimFingerprint
} = require("../utils/idempotency");

function createReservationRecords(
  input,
  volunteerId,
  idempotencyKey,
  currentTime = new Date()
) {
  const data = createClaimSchema.parse(input);

  const key = idempotencyKeySchema.parse(
    idempotencyKey
  );

  if (
    typeof volunteerId !== "string" ||
    !volunteerId.trim()
  ) {
    throw new Error("Volunteer identity is required");
  }

  const claimId = generateClaimId(
    volunteerId,
    key
  );

  const fingerprint =
    generateClaimFingerprint(data);

  const now = currentTime.toISOString();

  const expiresAt = new Date(
    currentTime.getTime() +
    RESERVATION_DURATION_MINUTES * 60 * 1000
  ).toISOString();

  const claim = {
    claimId,
    volunteerId,

    bundleId: data.bundleId,
    requestId: data.requestId,

    quantity: data.quantity,
    deliveredQuantity: 0,

    status: CLAIM_STATUS.RESERVED,

    idempotencyKey: key,
    fingerprint,

    expiresAt,
    version: 1,

    createdAt: now,
    updatedAt: now
  };

  const allocation = {
    allocationId: `${claimId}#1`,

    claimId,
    requestId: data.requestId,

    quantity: data.quantity,
    deliveredQuantity: 0,

    status: ALLOCATION_STATUS.ACTIVE,

    version: 1,

    createdAt: now,
    updatedAt: now
  };

  const auditEvent = {
    eventId: `${claimId}#RESERVED`,

    entityId: claimId,
    entityType: "CLAIM",

    eventType: "CLAIM_RESERVED",

    performedBy: volunteerId,

    bundleId: data.bundleId,
    requestId: data.requestId,

    quantity: data.quantity,

    previousStatus: null,
    newStatus: CLAIM_STATUS.RESERVED,

    operationId: claimId,

    timestamp: now
  };

  return {
    claim,
    allocation,
    auditEvent
  };
}

module.exports = {
  createReservationRecords
};
