const AppError = require("../utils/AppError");

const { CLAIM_STATUS } = require("../constants/claim");

const { getClaimById } = require("../repositories/claim.repository");

const { getInventoryById } = require("../repositories/inventory.repository");

const {
  pickupClaimAtomically,
  getAllocationById,
  releaseClaimAtomically,
} = require("../repositories/claimLifecycle.repository");

const { getRequestById } = require("../repositories/request.repository");

const { REQUEST_STATUS } = require("../constants/request");

const { ALLOCATION_STATUS } = require("../constants/allocation");

const { isInventoryConsistent } = require("../utils/inventoryInvariant");

const MAX_ATTEMPTS = 3;

const defaultDependencies = {
  getClaimById,

  getInventoryById,

  getRequestById,

  getAllocationById,

  pickupClaimAtomically,

  releaseClaimAtomically,

  now: () => new Date(),

  sleep: (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

// Verify claim existence and ownership
function validateClaimOwnership(claim, volunteerId) {
  if (!claim) {
    throw new AppError("Claim not found", 404, "CLAIM_NOT_FOUND");
  }

  if (claim.volunteerId !== volunteerId) {
    throw new AppError("You do not own this claim", 403, "CLAIM_ACCESS_DENIED");
  }
}

// Determine whether the transaction can be retried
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

// Confirm physical pickup of reserved resources
async function pickupClaim(
  claimId,
  volunteerId,
  dependencies = defaultDependencies,
) {
  if (typeof claimId !== "string" || !claimId.trim()) {
    throw new AppError("Valid claim ID is required", 400, "INVALID_CLAIM_ID");
  }

  if (typeof volunteerId !== "string" || !volunteerId.trim()) {
    throw new AppError(
      "Volunteer identity is required",
      401,
      "UNAUTHENTICATED",
    );
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // Read latest claim state
    const claim = await dependencies.getClaimById(claimId);

    validateClaimOwnership(claim, volunteerId);

    // Handle duplicate pickup requests
    if (
      claim.status === CLAIM_STATUS.IN_TRANSIT ||
      claim.status === CLAIM_STATUS.DELIVERED
    ) {
      return {
        claim,
        replayed: true,
      };
    }

    // Only reserved claims can be picked up
    if (claim.status !== CLAIM_STATUS.RESERVED) {
      throw new AppError(
        "Claim cannot be picked up in its current state",
        409,
        "INVALID_CLAIM_STATUS",
      );
    }

    // Validate reservation expiry
    const expiryTime = Date.parse(claim.expiresAt);

    if (!Number.isFinite(expiryTime)) {
      throw new AppError("Claim expiry is invalid", 500, "CLAIM_INCONSISTENT");
    }

    if (expiryTime <= dependencies.now().getTime()) {
      throw new AppError("Reservation has expired", 409, "RESERVATION_EXPIRED");
    }

    // Validate claim quantity
    if (
      !Number.isSafeInteger(claim.quantity) ||
      claim.quantity <= 0 ||
      !Number.isSafeInteger(claim.version) ||
      claim.version < 1 ||
      claim.deliveredQuantity !== 0
    ) {
      throw new AppError(
        "Claim data is inconsistent",
        500,
        "CLAIM_INCONSISTENT",
      );
    }

    // Retrieve inventory
    const inventory = await dependencies.getInventoryById(claim.bundleId);

    if (!inventory) {
      throw new AppError(
        "Inventory bundle not found",
        404,
        "INVENTORY_NOT_FOUND",
      );
    }

    if (
      !isInventoryConsistent(inventory) ||
      !Number.isSafeInteger(inventory.version) ||
      inventory.version < 1
    ) {
      throw new AppError(
        "Inventory is inconsistent",
        500,
        "INVENTORY_INCONSISTENT",
      );
    }

    if (inventory.reservedQuantity < claim.quantity) {
      throw new AppError(
        "Reserved stock is inconsistent with claim",
        500,
        "RESERVED_STOCK_INCONSISTENT",
      );
    }

    // Refresh server time before transaction
    const currentTime = dependencies.now();

    if (expiryTime <= currentTime.getTime()) {
      throw new AppError("Reservation has expired", 409, "RESERVATION_EXPIRED");
    }

    try {
      const updatedClaim = await dependencies.pickupClaimAtomically(
        claim,
        inventory,
        currentTime,
      );

      return {
        claim: updatedClaim,
        replayed: false,
      };
    } catch (error) {
      // Recover from concurrent pickup or lost response
      const latestClaim = await dependencies.getClaimById(claimId);

      validateClaimOwnership(latestClaim, volunteerId);

      if (
        latestClaim.status === CLAIM_STATUS.IN_TRANSIT ||
        latestClaim.status === CLAIM_STATUS.DELIVERED
      ) {
        return {
          claim: latestClaim,
          replayed: true,
        };
      }

      if (!isRetryableConflict(error)) {
        throw error;
      }

      if (latestClaim.status !== CLAIM_STATUS.RESERVED) {
        throw new AppError(
          "Claim status changed during pickup",
          409,
          "INVALID_CLAIM_STATUS",
        );
      }

      if (attempt === MAX_ATTEMPTS) {
        throw new AppError(
          "Pickup conflict. Please retry.",
          409,
          "PICKUP_CONFLICT",
        );
      }

      // Exponential backoff with random jitter
      const delay = 25 * 2 ** (attempt - 1) + Math.floor(Math.random() * 25);

      await dependencies.sleep(delay);
    }
  }
}


function validateReleaseRecords(
    claim,
    inventory,
    request,
    allocation
) {

    // Validate claim quantity and version
    if (
        !Number.isSafeInteger(claim.quantity) ||
        claim.quantity <= 0 ||
        !Number.isSafeInteger(claim.version) ||
        claim.version < 1 ||
        claim.deliveredQuantity !== 0
    ) {
        throw new AppError(
            "Claim data is inconsistent",
            500,
            "CLAIM_INCONSISTENT"
        );
    }


    // Validate inventory
    if (
        !inventory ||
        inventory.bundleId !== claim.bundleId ||
        !isInventoryConsistent(inventory) ||
        !Number.isSafeInteger(inventory.version) ||
        inventory.version < 1 ||
        inventory.reservedQuantity < claim.quantity
    ) {
        throw new AppError(
            "Reserved inventory is inconsistent",
            500,
            "INVENTORY_INCONSISTENT"
        );
    }


    // Validate shelter request
    if (
        !request ||
        request.requestId !== claim.requestId
    ) {
        throw new AppError(
            "Associated shelter request not found",
            500,
            "REQUEST_INCONSISTENT"
        );
    }

    const requestQuantities = [
        request.requiredQuantity,
        request.committedQuantity,
        request.deliveredQuantity,
        request.remainingQuantity
    ];

    const expectedRemaining =
        request.status === REQUEST_STATUS.CANCELLED
            ? 0
            : Math.max(
                0,
                request.requiredQuantity -
                request.committedQuantity -
                request.deliveredQuantity
            );

    if (
        !requestQuantities.every(
            (value) =>
                Number.isSafeInteger(value) &&
                value >= 0
        ) ||
        !Object.values(REQUEST_STATUS).includes(
            request.status
        ) ||
        !Number.isSafeInteger(request.version) ||
        request.version < 1 ||
        request.committedQuantity < claim.quantity ||
        request.remainingQuantity !== expectedRemaining
    ) {
        throw new AppError(
            "Shelter demand is inconsistent",
            500,
            "REQUEST_INCONSISTENT"
        );
    }


    // Validate initial allocation
    if (
        !allocation ||
        allocation.allocationId !== `${claim.claimId}#1` ||
        allocation.claimId !== claim.claimId ||
        allocation.requestId !== claim.requestId ||
        allocation.status !== ALLOCATION_STATUS.ACTIVE ||
        allocation.quantity !== claim.quantity ||
        allocation.deliveredQuantity !== 0 ||
        !Number.isSafeInteger(allocation.version) ||
        allocation.version < 1
    ) {
        throw new AppError(
            "Claim allocation is inconsistent",
            500,
            "ALLOCATION_INCONSISTENT"
        );
    }
}



async function releaseClaim(
    claimId,
    targetStatus,
    performedBy,
    dependencies = defaultDependencies
) {

    if (
        typeof claimId !== "string" ||
        !claimId.trim()
    ) {
        throw new AppError(
            "Valid claim ID is required",
            400,
            "INVALID_CLAIM_ID"
        );
    }

    const isExpiry =
        targetStatus === CLAIM_STATUS.EXPIRED;


    // Validate access to the claim
    function validateAccess(claim) {

        if (isExpiry) {

            if (!claim) {
                throw new AppError(
                    "Claim not found",
                    404,
                    "CLAIM_NOT_FOUND"
                );
            }

        } else {

            validateClaimOwnership(
                claim,
                performedBy
            );
        }
    }


    for (
        let attempt = 1;
        attempt <= MAX_ATTEMPTS;
        attempt++
    ) {

        // Read current claim state
        const claim =
            await dependencies.getClaimById(claimId);

        validateAccess(claim);


        // Idempotent replay
        if (claim.status === targetStatus) {

            return {
                claim,
                replayed: true
            };
        }


        // Never release in-transit or delivered stock
        if (claim.status !== CLAIM_STATUS.RESERVED) {

            throw new AppError(
                "Claim cannot be released in its current state",
                409,
                "INVALID_CLAIM_STATUS"
            );
        }


        // Validate expiry timestamp
        const expiryTime = Date.parse(claim.expiresAt);

        if (!Number.isFinite(expiryTime)) {

            throw new AppError(
                "Claim expiry is invalid",
                500,
                "CLAIM_INCONSISTENT"
            );
        }


        // Expiry cannot happen before the deadline
        if (
            isExpiry &&
            expiryTime > dependencies.now().getTime()
        ) {
            throw new AppError(
                "Reservation has not expired yet",
                409,
                "RESERVATION_NOT_EXPIRED"
            );
        }


        // Retrieve associated records concurrently
        const [
            inventory,
            request,
            allocation
        ] = await Promise.all([

            dependencies.getInventoryById(
                claim.bundleId
            ),

            dependencies.getRequestById(
                claim.requestId
            ),

            dependencies.getAllocationById(
                `${claim.claimId}#1`
            )
        ]);


        // Validate latest database records
        try {

            validateReleaseRecords(
                claim,
                inventory,
                request,
                allocation
            );

        } catch (error) {

            // A concurrent transition may have changed
            // the records after our initial claim read.
            const latestClaim =
                await dependencies.getClaimById(claimId);

            validateAccess(latestClaim);

            if (latestClaim.status === targetStatus) {

                return {
                    claim: latestClaim,
                    replayed: true
                };
            }

            if (
                latestClaim.status !== CLAIM_STATUS.RESERVED
            ) {
                throw new AppError(
                    "Claim status changed during release",
                    409,
                    "INVALID_CLAIM_STATUS"
                );
            }

            throw error;
        }


        const currentTime = dependencies.now();

        if (
            isExpiry &&
            expiryTime > currentTime.getTime()
        ) {
            throw new AppError(
                "Reservation has not expired yet",
                409,
                "RESERVATION_NOT_EXPIRED"
            );
        }


        try {

            const updatedClaim =
                await dependencies.releaseClaimAtomically(
                    claim,
                    inventory,
                    request,
                    allocation,
                    targetStatus,
                    performedBy,
                    currentTime
                );

            return {
                claim: updatedClaim,
                replayed: false
            };

        } catch (error) {

            // Recover from duplicate requests
            // or a lost successful response
            const latestClaim =
                await dependencies.getClaimById(claimId);

            validateAccess(latestClaim);

            if (latestClaim.status === targetStatus) {

                return {
                    claim: latestClaim,
                    replayed: true
                };
            }


            if (!isRetryableConflict(error)) {
                throw error;
            }


            if (
                latestClaim.status !== CLAIM_STATUS.RESERVED
            ) {
                throw new AppError(
                    "Claim status changed during release",
                    409,
                    "INVALID_CLAIM_STATUS"
                );
            }


            if (attempt === MAX_ATTEMPTS) {

                throw new AppError(
                    "Release conflict. Please retry.",
                    409,
                    "RELEASE_CONFLICT"
                );
            }


            const delay =
                25 * (2 ** (attempt - 1)) +
                Math.floor(Math.random() * 25);

            await dependencies.sleep(delay);
        }
    }
}

async function cancelClaim(
    claimId,
    volunteerId,
    dependencies = defaultDependencies
) {

    if (
        typeof volunteerId !== "string" ||
        !volunteerId.trim()
    ) {
        throw new AppError(
            "Volunteer identity is required",
            401,
            "UNAUTHENTICATED"
        );
    }

    return releaseClaim(
        claimId,
        CLAIM_STATUS.CANCELLED,
        volunteerId,
        dependencies
    );
}

async function expireClaim(
    claimId,
    dependencies = defaultDependencies
) {

    return releaseClaim(
        claimId,
        CLAIM_STATUS.EXPIRED,
        "SYSTEM",
        dependencies
    );
}

module.exports = {
    pickupClaim,
    cancelClaim,
    expireClaim
};