
const AppError = require("../utils/AppError");

const {
    reallocationSchema
} = require("../schemas/reallocation.schema");

const {
    idempotencyKeySchema
} = require("../schemas/claim.schema");

const {
    getClaimById
} = require("../repositories/claim.repository");

const {
    getInventoryById
} = require("../repositories/inventory.repository");

const {
    getRequestById
} = require("../repositories/request.repository");

const {
    getAllocationById
} = require("../repositories/claimLifecycle.repository");

const {
    generateReallocationOperationId,
    generateReallocationFingerprint,
    getReallocationEvent,
    getShelterById,
    reallocateAtomically
} = require("../repositories/reallocation.repository");

const {
    calculateTransferableQuantity,
    calculateDistanceKm,
    isValidLocation,
    planReallocation
} = require("../utils/reallocationPlanner");

const {
    calculateRemainingDemand
} = require("../utils/requestDemand");

const {
    isInventoryConsistent
} = require("../utils/inventoryInvariant");


const MAX_DISTANCE_KM = 25;

const defaultDependencies = {
    getClaimById,
    getInventoryById,
    getRequestById,
    getAllocationById,
    getReallocationEvent,
    getShelterById,
    reallocateAtomically,

    now: () => new Date()
};


function validateIdentity(volunteerId) {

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
}


function validateClaim(claim, volunteerId) {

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

    if (claim.status !== "IN_TRANSIT") {
        throw new AppError(
            "Only in-transit claims can be reallocated",
            409,
            "INVALID_CLAIM_STATUS"
        );
    }
}


function validateAllocation(allocation, claim) {

    if (!allocation) {
        throw new AppError(
            "Allocation not found",
            404,
            "ALLOCATION_NOT_FOUND"
        );
    }

    if (allocation.claimId !== claim.claimId) {
        throw new AppError(
            "Allocation does not belong to claim",
            403,
            "ALLOCATION_ACCESS_DENIED"
        );
    }

    if (allocation.status !== "ACTIVE") {
        throw new AppError(
            "Allocation is not active",
            409,
            "INVALID_ALLOCATION_STATUS"
        );
    }
}


function validateRequestRecord(request) {

    if (!request) {
        throw new AppError(
            "Shelter request not found",
            404,
            "REQUEST_NOT_FOUND"
        );
    }

    const quantities = [
        request.requiredQuantity,
        request.committedQuantity,
        request.deliveredQuantity,
        request.remainingQuantity
    ];

    const expectedRemaining =
        request.status === "CANCELLED"
            ? 0
            : calculateRemainingDemand(request);

    if (
        !quantities.every(value =>
            Number.isSafeInteger(value) &&
            value >= 0
        ) ||

        !Number.isSafeInteger(request.version) ||

        request.version < 1 ||

        !["OPEN", "FULFILLED", "CANCELLED"]
            .includes(request.status) ||

        request.remainingQuantity !== expectedRemaining
    ) {
        throw new AppError(
            "Shelter request is inconsistent",
            500,
            "REQUEST_INCONSISTENT"
        );
    }
}


function validateShelter(shelter) {

    if (
        !shelter ||

        shelter.isActive !== true ||

        shelter.verificationStatus !== "VERIFIED" ||

        !isValidLocation(shelter)
    ) {
        throw new AppError(
            "Destination shelter is not eligible",
            409,
            "SHELTER_NOT_ELIGIBLE"
        );
    }
}


function resolveExistingReallocation(
    event,
    fingerprint,
    volunteerId
) {

    if (
        event.eventType !== "CLAIM_REALLOCATED" ||

        event.performedBy !== volunteerId ||

        !event.result
    ) {
        throw new AppError(
            "Reallocation audit event is inconsistent",
            500,
            "REALLOCATION_EVENT_INCONSISTENT"
        );
    }

    if (event.fingerprint !== fingerprint) {
        throw new AppError(
            "Idempotency key already used with different input",
            409,
            "IDEMPOTENCY_KEY_REUSED"
        );
    }

    return {
        reallocation: event.result,
        replayed: true
    };
}


function isTransactionConflict(error) {

    if (error.name === "TransactionConflictException") {
        return true;
    }

    if (error.name !== "TransactionCanceledException") {
        return false;
    }

    const reasons = error.CancellationReasons ?? [];

    const codes = reasons
        .map(reason => reason.Code)
        .filter(code => code !== "None");

    return codes.length > 0 &&

        codes.every(code =>
            code === "ConditionalCheckFailed" ||
            code === "TransactionConflict"
        );
}


async function loadSourceRecords(
    claimId,
    allocationId,
    volunteerId,
    dependencies
) {

    const claim =
        await dependencies.getClaimById(claimId);

    validateClaim(claim, volunteerId);

    const [allocation, inventory] =
        await Promise.all([

            dependencies.getAllocationById(
                allocationId
            ),

            dependencies.getInventoryById(
                claim.bundleId
            )
        ]);

    validateAllocation(allocation, claim);

    if (!inventory) {
        throw new AppError(
            "Inventory bundle not found",
            404,
            "INVENTORY_NOT_FOUND"
        );
    }

    if (
        inventory.bundleId !== claim.bundleId ||

        !isInventoryConsistent(inventory)
    ) {
        throw new AppError(
            "Inventory is inconsistent",
            500,
            "INVENTORY_INCONSISTENT"
        );
    }

    const sourceRequest =
        await dependencies.getRequestById(
            allocation.requestId
        );

    validateRequestRecord(sourceRequest);

    if (
        sourceRequest.itemType !== inventory.itemType ||

        sourceRequest.sizeCategory !== inventory.sizeCategory
    ) {
        throw new AppError(
            "Source request is incompatible with inventory",
            500,
            "ITEM_COMPATIBILITY_MISMATCH"
        );
    }

    return {
        claim,
        allocation,
        inventory,
        sourceRequest
    };
}


async function getReallocationOptions(
    input,
    volunteerId,
    candidates,
    dependencies = defaultDependencies
) {

    validateIdentity(volunteerId);

    const records = await loadSourceRecords(
        input.claimId,
        input.sourceAllocationId,
        volunteerId,
        dependencies
    );

    const sourceShelter =
        await dependencies.getShelterById(
            records.sourceRequest.shelterId
        );

    if (!isValidLocation(sourceShelter)) {
        throw new AppError(
            "Source shelter location is unavailable",
            409,
            "SOURCE_LOCATION_UNAVAILABLE"
        );
    }

    return planReallocation({

        ...records,

        candidates,

        origin: sourceShelter,

        maxDistanceKm: MAX_DISTANCE_KM
    });
}


async function confirmReallocation(
    input,
    volunteerId,
    idempotencyKey,
    dependencies = defaultDependencies
) {

    validateIdentity(volunteerId);

    const data = reallocationSchema.parse(input);

    const key =
        idempotencyKeySchema.parse(idempotencyKey);

    const operationId =
        generateReallocationOperationId(
            volunteerId,
            key
        );

    const fingerprint =
        generateReallocationFingerprint(data);


    // Recover an already completed operation

    async function recoverExistingOperation() {

        const event =
            await dependencies.getReallocationEvent(
                operationId
            );

        if (!event) {
            return null;
        }

        return resolveExistingReallocation(
            event,
            fingerprint,
            volunteerId
        );
    }


    // STEP 1: Check idempotency before validation

    const existing =
        await recoverExistingOperation();

    if (existing) {
        return existing;
    }


    try {

        // STEP 2: Retrieve current source records

        const records = await loadSourceRecords(
            data.claimId,
            data.sourceAllocationId,
            volunteerId,
            dependencies
        );

        const {
            claim,
            allocation,
            inventory,
            sourceRequest
        } = records;


        // STEP 3: Reject identical source and destination

        if (
            data.destinationRequestId ===
                sourceRequest.requestId
        ) {
            throw new AppError(
                "Source and destination must differ",
                409,
                "SAME_DESTINATION"
            );
        }


        // STEP 4: Retrieve destination request

        const destinationRequest =
            await dependencies.getRequestById(
                data.destinationRequestId
            );

        validateRequestRecord(destinationRequest);


        // STEP 5: Reject stale recommendations

        if (
            claim.version !==
                data.expectedClaimVersion ||

            allocation.version !==
                data.expectedAllocationVersion ||

            sourceRequest.version !==
                data.expectedSourceVersion ||

            destinationRequest.version !==
                data.expectedDestinationVersion
        ) {
            throw new AppError(
                "Recommendation is outdated. Refresh and try again.",
                409,
                "STALE_REALLOCATION_PLAN"
            );
        }


        // STEP 6: Validate destination compatibility

        if (destinationRequest.status !== "OPEN") {
            throw new AppError(
                "Destination request is not open",
                409,
                "DESTINATION_NOT_OPEN"
            );
        }

        if (
            destinationRequest.shelterId ===
                sourceRequest.shelterId
        ) {
            throw new AppError(
                "Destination shelter must differ",
                409,
                "SAME_DESTINATION"
            );
        }

        if (
            destinationRequest.itemType !==
                inventory.itemType ||

            destinationRequest.sizeCategory !==
                inventory.sizeCategory
        ) {
            throw new AppError(
                "Destination item or size is incompatible",
                409,
                "ITEM_COMPATIBILITY_MISMATCH"
            );
        }


        // STEP 7: Calculate current transferable quantity

        const transferableQuantity =
            calculateTransferableQuantity(
                claim,
                allocation,
                sourceRequest
            );

        if (data.quantity > transferableQuantity) {
            throw new AppError(
                "Transfer exceeds current transferable excess",
                409,
                "TRANSFERABLE_QUANTITY_EXCEEDED"
            );
        }

        if (
            inventory.inTransitQuantity < data.quantity
        ) {
            throw new AppError(
                "Insufficient physical stock in transit",
                409,
                "INSUFFICIENT_IN_TRANSIT_STOCK"
            );
        }

        if (
            destinationRequest.remainingQuantity <
                data.quantity
        ) {
            throw new AppError(
                "Destination demand is insufficient",
                409,
                "INSUFFICIENT_DESTINATION_DEMAND"
            );
        }


        // STEP 8: Verify shelter eligibility and distance

        const [sourceShelter, destinationShelter] =
            await Promise.all([

                dependencies.getShelterById(
                    sourceRequest.shelterId
                ),

                dependencies.getShelterById(
                    destinationRequest.shelterId
                )
            ]);

        validateShelter(destinationShelter);

        if (!isValidLocation(sourceShelter)) {
            throw new AppError(
                "Source shelter location is unavailable",
                409,
                "SOURCE_LOCATION_UNAVAILABLE"
            );
        }

        const distanceKm = calculateDistanceKm(
            sourceShelter,
            destinationShelter
        );

        if (distanceKm > MAX_DISTANCE_KM) {
            throw new AppError(
                "Destination is outside the service area",
                409,
                "DESTINATION_OUTSIDE_SERVICE_AREA"
            );
        }


        // STEP 9: Execute atomic reallocation

        const result =
            await dependencies.reallocateAtomically(

                {
                    ...records,

                    destinationRequest,

                    destinationShelter
                },

                data,

                volunteerId,

                operationId,

                fingerprint,

                dependencies.now()
            );

        return {
            reallocation: result,
            replayed: false
        };

    } catch (error) {

        // Recover if the transaction succeeded
        // but its response was lost

        const recovered =
            await recoverExistingOperation();

        if (recovered) {
            return recovered;
        }


        // Do not automatically retry stale decisions

        if (isTransactionConflict(error)) {

            throw new AppError(
                "Reallocation data changed. Refresh recommendations.",
                409,
                "REALLOCATION_CONFLICT"
            );
        }

        throw error;
    }
}


module.exports = {
    getReallocationOptions,
    confirmReallocation
};
