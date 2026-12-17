
const AppError = require("../utils/AppError");

const {
  createReservationRecords
} = require("./claim.service");

const {
  validateReservation
} = require("../utils/reservationValidation");

const {
  getInventoryById
} = require("../repositories/inventory.repository");

const {
  getRequestById
} = require("../repositories/request.repository");

const {
  getClaimById,
  reserveClaimAtomically
} = require("../repositories/claim.repository");

const MAX_ATTEMPTS = 3;

const defaultDependencies = {
  getInventoryById,
  getRequestById,
  getClaimById,
  reserveClaimAtomically,

  sleep: (milliseconds) =>
    new Promise(resolve =>
      setTimeout(resolve, milliseconds)
    )
};

function resolveExistingClaim(existing, proposed) {
  if (existing.fingerprint !== proposed.fingerprint) {
    throw new AppError(
      "Idempotency key already used with different input",
      409,
      "IDEMPOTENCY_KEY_REUSED"
    );
  }

  return {
    claim: existing,
    replayed: true
  };
}

function isRetryableConflict(error) {
  if (error.name === "TransactionConflictException") {
    return true;
  }

  if (error.name !== "TransactionCanceledException") {
    return false;
  }

  const reasons = (error.CancellationReasons ?? [])
    .map(reason => reason.Code)
    .filter(code => code && code !== "None");

  return (
    reasons.length > 0 &&
    reasons.every(code =>
      code === "ConditionalCheckFailed" ||
      code === "TransactionConflict"
    )
  );
}

async function reserveClaim(
  input,
  volunteerId,
  idempotencyKey,
  dependencies = defaultDependencies
) {
  const records = createReservationRecords(
    input,
    volunteerId,
    idempotencyKey
  );

  const { claim } = records;

  for (
    let attempt = 1;
    attempt <= MAX_ATTEMPTS;
    attempt++
  ) {
    // 1. Check whether this reservation already exists
    const existing = await dependencies.getClaimById(
      claim.claimId
    );

    if (existing) {
      return resolveExistingClaim(existing, claim);
    }

    // 2. Read current inventory and shelter demand
    const [inventory, request] = await Promise.all([
      dependencies.getInventoryById(claim.bundleId),
      dependencies.getRequestById(claim.requestId)
    ]);

    // 3. Validate current business conditions
    try {
      validateReservation(
        inventory,
        request,
        claim.quantity
      );
    } catch (error) {
      // A concurrent duplicate may have committed
      // after our first claim lookup.
      const existing =
        await dependencies.getClaimById(claim.claimId);

      if (existing) {
        return resolveExistingClaim(existing, claim);
      }

      throw error;
    }

    try {
      // 4. Execute all five database operations
      const savedClaim =
        await dependencies.reserveClaimAtomically(
          records,
          inventory,
          request
        );

      return {
        claim: savedClaim,
        replayed: false
      };
    } catch (error) {
      // 5. Check whether this operation already committed
      const existing =
        await dependencies.getClaimById(claim.claimId);

      if (existing) {
        return resolveExistingClaim(existing, claim);
      }

      // 6. Retry only recognized transaction conflicts
      if (!isRetryableConflict(error)) {
        throw error;
      }

      if (attempt === MAX_ATTEMPTS) {
        throw new AppError(
          "Reservation conflict. Please try again.",
          409,
          "RESERVATION_CONFLICT"
        );
      }

      // Small exponential backoff with jitter
      const delay =
        25 * (2 ** (attempt - 1)) +
        Math.floor(Math.random() * 25);

      await dependencies.sleep(delay);
    }
  }
}

module.exports = {
  reserveClaim
};
