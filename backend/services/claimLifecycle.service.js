
const AppError = require("../utils/AppError");

const {
    CLAIM_STATUS
} = require("../constants/claim");

const {
    getClaimById
} = require("../repositories/claim.repository");

const {
    getInventoryById
} = require("../repositories/inventory.repository");

const {
    pickupClaimAtomically
} = require("../repositories/claimLifecycle.repository");

const {
    isInventoryConsistent
} = require("../utils/inventoryInvariant");


const MAX_ATTEMPTS = 3;


const defaultDependencies = {

    getClaimById,

    getInventoryById,

    pickupClaimAtomically,

    now: () => new Date(),

    sleep: (milliseconds) =>
        new Promise((resolve) =>
            setTimeout(resolve, milliseconds)
        )
};


// Verify claim existence and ownership
function validateClaimOwnership(claim, volunteerId) {

    if (!claim) {

        throw new AppError(
            "Claim not found",
            404,
            "CLAIM_NOT_FOUND"
        );
    }


    if (claim.volunteerId !== volunteerId) {

        throw new AppError(
            "You do not own this claim",
            403,
            "CLAIM_ACCESS_DENIED"
        );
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
        reasons.every((code) =>
            code === "ConditionalCheckFailed" ||
            code === "TransactionConflict"
        )
    );
}


// Confirm physical pickup of reserved resources
async function pickupClaim(
    claimId,
    volunteerId,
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


    for (
        let attempt = 1;
        attempt <= MAX_ATTEMPTS;
        attempt++
    ) {

        // Read latest claim state
        const claim = await dependencies.getClaimById(
            claimId
        );

        validateClaimOwnership(claim, volunteerId);


        // Handle duplicate pickup requests
        if (
            claim.status === CLAIM_STATUS.IN_TRANSIT ||
            claim.status === CLAIM_STATUS.DELIVERED
        ) {

            return {
                claim,
                replayed: true
            };
        }


        // Only reserved claims can be picked up
        if (claim.status !== CLAIM_STATUS.RESERVED) {

            throw new AppError(
                "Claim cannot be picked up in its current state",
                409,
                "INVALID_CLAIM_STATUS"
            );
        }


        // Validate reservation expiry
        const expiryTime = Date.parse(claim.expiresAt);

        if (!Number.isFinite(expiryTime)) {

            throw new AppError(
                "Claim expiry is invalid",
                500,
                "CLAIM_INCONSISTENT"
            );
        }


        if (expiryTime <= dependencies.now().getTime()) {

            throw new AppError(
                "Reservation has expired",
                409,
                "RESERVATION_EXPIRED"
            );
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
                "CLAIM_INCONSISTENT"
            );
        }


        // Retrieve inventory
        const inventory =
            await dependencies.getInventoryById(
                claim.bundleId
            );


        if (!inventory) {

            throw new AppError(
                "Inventory bundle not found",
                404,
                "INVENTORY_NOT_FOUND"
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
                "INVENTORY_INCONSISTENT"
            );
        }


        if (
            inventory.reservedQuantity < claim.quantity
        ) {

            throw new AppError(
                "Reserved stock is inconsistent with claim",
                500,
                "RESERVED_STOCK_INCONSISTENT"
            );
        }


        // Refresh server time before transaction
        const currentTime = dependencies.now();

        if (expiryTime <= currentTime.getTime()) {

            throw new AppError(
                "Reservation has expired",
                409,
                "RESERVATION_EXPIRED"
            );
        }


        try {

            const updatedClaim =
                await dependencies.pickupClaimAtomically(
                    claim,
                    inventory,
                    currentTime
                );


            return {
                claim: updatedClaim,
                replayed: false
            };

        } catch (error) {

            // Recover from concurrent pickup or lost response
            const latestClaim =
                await dependencies.getClaimById(claimId);

            validateClaimOwnership(
                latestClaim,
                volunteerId
            );


            if (
                latestClaim.status === CLAIM_STATUS.IN_TRANSIT ||
                latestClaim.status === CLAIM_STATUS.DELIVERED
            ) {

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
                    "Claim status changed during pickup",
                    409,
                    "INVALID_CLAIM_STATUS"
                );
            }


            if (attempt === MAX_ATTEMPTS) {

                throw new AppError(
                    "Pickup conflict. Please retry.",
                    409,
                    "PICKUP_CONFLICT"
                );
            }


            // Exponential backoff with random jitter
            const delay =
                25 * (2 ** (attempt - 1)) +
                Math.floor(Math.random() * 25);

            await dependencies.sleep(delay);
        }
    }
}


module.exports = {
    pickupClaim
};
