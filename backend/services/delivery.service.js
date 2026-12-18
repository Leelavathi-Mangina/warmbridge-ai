const AppError = require("../utils/AppError");

const { deliverySchema } = require("../schemas/delivery.schema");

const { idempotencyKeySchema } = require("../schemas/claim.schema");

const { CLAIM_STATUS } = require("../constants/claim");

const { REQUEST_STATUS } = require("../constants/request");

const { ALLOCATION_STATUS } = require("../constants/allocation");

const { getClaimById } = require("../repositories/claim.repository");

const { getInventoryById } = require("../repositories/inventory.repository");

const { getRequestById } = require("../repositories/request.repository");

const {
  getAllocationById,
} = require("../repositories/claimLifecycle.repository");

const {
  generateDeliveryOperationId,
  generateDeliveryFingerprint,
  getDeliveryEvent,
  deliverAtomically,
} = require("../repositories/delivery.repository");

const { isInventoryConsistent } = require("../utils/inventoryInvariant");

const MAX_ATTEMPTS = 3;

const defaultDependencies = {
  getClaimById,

  getInventoryById,

  getRequestById,

  getAllocationById,

  getDeliveryEvent,

  deliverAtomically,

  now: () => new Date(),

  sleep: (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

function isValidQuantity(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isValidVersion(version) {
  return Number.isSafeInteger(version) && version >= 1;
}

function isRetryableConflict(error) {
  if (error.name === "TransactionConflictException") {
    return true;
  }

  if (error.name !== "TransactionCanceledException") {
    return false;
  }

  const reasons = (error.CancellationReasons ?? [])
    .map((reason) => reason.Code)
    .filter((code) => code && code !== "None");

  return (
    reasons.length > 0 &&
    reasons.every(
      (code) =>
        code === "ConditionalCheckFailed" || code === "TransactionConflict",
    )
  );
}

// Recover previously completed delivery

function resolveExistingDelivery(event, fingerprint, volunteerId) {
  if (
    event.eventType !== "DELIVERY_CONFIRMED" ||
    event.performedBy !== volunteerId ||
    !event.result
  ) {
    throw new AppError(
      "Delivery operation is inconsistent",
      500,
      "DELIVERY_EVENT_INCONSISTENT",
    );
  }

  if (event.fingerprint !== fingerprint) {
    throw new AppError(
      "Idempotency key already used with different input",
      409,
      "IDEMPOTENCY_KEY_REUSED",
    );
  }

  return {
    delivery: event.result,
    replayed: true,
  };
}

function validateDeliveryClaim(claim, volunteerId, quantity) {
  if (!claim) {
    throw new AppError("Claim not found", 404, "CLAIM_NOT_FOUND");
  }

  if (claim.volunteerId !== volunteerId) {
    throw new AppError("You do not own this claim", 403, "CLAIM_ACCESS_DENIED");
  }

  if (claim.status !== CLAIM_STATUS.IN_TRANSIT) {
    throw new AppError("Claim must be in transit", 409, "INVALID_CLAIM_STATUS");
  }

  if (
    !isValidQuantity(claim.quantity) ||
    claim.quantity === 0 ||
    !isValidQuantity(claim.deliveredQuantity) ||
    claim.deliveredQuantity >= claim.quantity ||
    !isValidVersion(claim.version)
  ) {
    throw new AppError("Claim data is inconsistent", 500, "CLAIM_INCONSISTENT");
  }

  const remainingClaimQuantity = claim.quantity - claim.deliveredQuantity;

  if (quantity > remainingClaimQuantity) {
    throw new AppError(
      "Delivery exceeds remaining claim quantity",
      409,
      "CLAIM_QUANTITY_EXCEEDED",
    );
  }
}

function validateDeliveryRecords(records, quantity) {
  const { claim, inventory, request, allocation } = records;

  // Validate inventory

  if (!inventory) {
    throw new AppError(
      "Inventory bundle not found",
      404,
      "INVENTORY_NOT_FOUND",
    );
  }

  if (
    inventory.bundleId !== claim.bundleId ||
    !isInventoryConsistent(inventory) ||
    !isValidVersion(inventory.version)
  ) {
    throw new AppError(
      "Inventory is inconsistent",
      500,
      "INVENTORY_INCONSISTENT",
    );
  }

  if (inventory.inTransitQuantity < quantity) {
    throw new AppError(
      "Insufficient in-transit inventory",
      409,
      "INSUFFICIENT_IN_TRANSIT_STOCK",
    );
  }

  // Validate allocation

  if (!allocation) {
    throw new AppError("Allocation not found", 404, "ALLOCATION_NOT_FOUND");
  }

  if (allocation.claimId !== claim.claimId) {
    throw new AppError(
      "Allocation does not belong to this claim",
      403,
      "ALLOCATION_ACCESS_DENIED",
    );
  }

  if (allocation.status !== ALLOCATION_STATUS.ACTIVE) {
    throw new AppError(
      "Allocation is not active",
      409,
      "INVALID_ALLOCATION_STATUS",
    );
  }

  if (
    !isValidQuantity(allocation.quantity) ||
    allocation.quantity === 0 ||
    !isValidQuantity(allocation.deliveredQuantity) ||
    allocation.deliveredQuantity >= allocation.quantity ||
    allocation.quantity > claim.quantity ||
    allocation.deliveredQuantity > claim.deliveredQuantity ||
    !isValidVersion(allocation.version)
  ) {
    throw new AppError(
      "Allocation data is inconsistent",
      500,
      "ALLOCATION_INCONSISTENT",
    );
  }

  const remainingAllocationQuantity =
    allocation.quantity - allocation.deliveredQuantity;

  if (quantity > remainingAllocationQuantity) {
    throw new AppError(
      "Delivery exceeds allocation quantity",
      409,
      "ALLOCATION_QUANTITY_EXCEEDED",
    );
  }

  // Validate shelter request

  if (!request) {
    throw new AppError("Shelter request not found", 404, "REQUEST_NOT_FOUND");
  }

  if (request.requestId !== allocation.requestId) {
    throw new AppError(
      "Allocation request is inconsistent",
      500,
      "REQUEST_INCONSISTENT",
    );
  }

  if (request.status !== REQUEST_STATUS.OPEN) {
    throw new AppError("Shelter request is not open", 409, "REQUEST_NOT_OPEN");
  }

  const requestQuantities = [
    request.requiredQuantity,

    request.committedQuantity,

    request.deliveredQuantity,

    request.remainingQuantity,
  ];

  const expectedRemaining = Math.max(
    0,
    request.requiredQuantity -
      request.committedQuantity -
      request.deliveredQuantity,
  );

  if (
    !requestQuantities.every(isValidQuantity) ||
    !isValidVersion(request.version) ||
    request.remainingQuantity !== expectedRemaining
  ) {
    throw new AppError(
      "Shelter demand is inconsistent",
      500,
      "REQUEST_INCONSISTENT",
    );
  }

  // Validate item compatibility

  if (
    inventory.itemType !== request.itemType ||
    inventory.sizeCategory !== request.sizeCategory
  ) {
    throw new AppError(
      "Inventory and shelter request are incompatible",
      409,
      "ITEM_COMPATIBILITY_MISMATCH",
    );
  }

  // Validate latest actual shelter need

  const undeliveredDemand = Math.max(
    0,
    request.requiredQuantity - request.deliveredQuantity,
  );

  if (quantity > undeliveredDemand) {
    throw new AppError(
      "Delivery exceeds current shelter demand",
      409,
      "SHELTER_DEMAND_EXCEEDED",
    );
  }

  if (request.committedQuantity < quantity) {
    throw new AppError(
      "Insufficient shelter commitment",
      409,
      "INSUFFICIENT_COMMITMENT",
    );
  }
}

async function confirmDelivery(
  input,
  volunteerId,
  idempotencyKey,
  dependencies = defaultDependencies,
) {
  // Validate authenticated identity

  if (typeof volunteerId !== "string" || !volunteerId.trim()) {
    throw new AppError(
      "Volunteer identity is required",
      401,
      "UNAUTHENTICATED",
    );
  }

  // Validate input and generate operation identity

  const data = deliverySchema.parse(input);

  const key = idempotencyKeySchema.parse(idempotencyKey);

  const operationId = generateDeliveryOperationId(volunteerId, key);

  const fingerprint = generateDeliveryFingerprint(data);

  // Reusable idempotency recovery

  async function recoverExistingDelivery() {
    const event = await dependencies.getDeliveryEvent(operationId);

    if (!event) {
      return null;
    }

    return resolveExistingDelivery(event, fingerprint, volunteerId);
  }

  // Bounded retry loop

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // STEP 1: Check idempotency before state validation

    const existing = await recoverExistingDelivery();

    if (existing) {
      return existing;
    }

    let records;

    // STEP 2: Retrieve and validate records

    try {

      const claim = await dependencies.getClaimById(data.claimId);

      validateDeliveryClaim(claim, volunteerId, data.quantity);

      const [inventory, allocation] = await Promise.all([
        dependencies.getInventoryById(claim.bundleId),

        dependencies.getAllocationById(data.allocationId),
      ]);

      if (!allocation) {
        throw new AppError("Allocation not found", 404, "ALLOCATION_NOT_FOUND");
      }

      if (allocation.claimId !== claim.claimId) {
        throw new AppError(
          "Allocation does not belong to this claim",
          403,
          "ALLOCATION_ACCESS_DENIED",
        );
      }

      // Use allocation request ID,
      // not original claim request ID

      const request = await dependencies.getRequestById(allocation.requestId);

      records = {
        claim,
        inventory,
        request,
        allocation,
      };

      validateDeliveryRecords(records, data.quantity);
    } catch (error) {
      // A concurrent duplicate operation
      // may have completed during our reads.

      const recovered = await recoverExistingDelivery();

      if (recovered) {
        return recovered;
      }

      // Retry validation against fresh records
      // if another operation changed claim state.

      if (records && error.statusCode !== 403) {
        const latestClaim = await dependencies.getClaimById(data.claimId);

        if (
          latestClaim &&
          latestClaim.version !== records.claim.version &&
          attempt < MAX_ATTEMPTS
        ) {
          await dependencies.sleep(25 * 2 ** (attempt - 1));

          continue;
        }
      }

      throw error;
    }

    // STEP 3: Execute atomic delivery

    try {
      const delivery = await dependencies.deliverAtomically(
        records,

        data,

        volunteerId,

        operationId,

        fingerprint,

        dependencies.now(),
      );

      return {
        delivery,
        replayed: false,
      };
    } catch (error) {
      // STEP 4: Recover a successful operation
      // whose response was lost

      const recovered = await recoverExistingDelivery();

      if (recovered) {
        return recovered;
      }

      // Do not retry unexpected database errors

      if (!isRetryableConflict(error)) {
        throw error;
      }

      // Stop after maximum retry attempts

      if (attempt === MAX_ATTEMPTS) {
        throw new AppError(
          "Delivery conflict. Please retry.",
          409,
          "DELIVERY_CONFLICT",
        );
      }

      // Exponential backoff with jitter

      const delay = 25 * 2 ** (attempt - 1) + Math.floor(Math.random() * 25);

      await dependencies.sleep(delay);
    }
  }
}

module.exports = {
  confirmDelivery,
};
