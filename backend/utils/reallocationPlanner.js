
const {
    calculateRemainingDemand,
    calculateExcessCommitment
} = require("./requestDemand");

const URGENCY_PRIORITY = Object.freeze({
    HIGH: 1,
    MEDIUM: 2,
    LOW: 3
});

const EARTH_RADIUS_KM = 6371;


// Validate geographical coordinates

function isValidLocation(location) {

    return Boolean(
        location &&

        Number.isFinite(location.latitude) &&
        Number.isFinite(location.longitude) &&

        location.latitude >= -90 &&
        location.latitude <= 90 &&

        location.longitude >= -180 &&
        location.longitude <= 180
    );
}


// Convert degrees to radians

function toRadians(degrees) {

    return degrees * Math.PI / 180;
}


// Haversine straight-line distance

function calculateDistanceKm(origin, destination) {

    if (
        !isValidLocation(origin) ||
        !isValidLocation(destination)
    ) {
        throw new Error("Invalid geographical coordinates");
    }

    const lat1 = toRadians(origin.latitude);
    const lat2 = toRadians(destination.latitude);

    const deltaLat = lat2 - lat1;

    const deltaLon = toRadians(
        destination.longitude - origin.longitude
    );

    const a =
        Math.sin(deltaLat / 2) ** 2 +

        Math.cos(lat1) *
        Math.cos(lat2) *
        Math.sin(deltaLon / 2) ** 2;

    const safeA = Math.max(0, Math.min(1, a));

    return 2 * EARTH_RADIUS_KM *
        Math.asin(Math.sqrt(safeA));
}


// Calculate transferable excess for one allocation

function calculateTransferableQuantity(
    claim,
    allocation,
    sourceRequest
) {

    if (
        claim.status !== "IN_TRANSIT" ||
        allocation.status !== "ACTIVE" ||

        allocation.claimId !== claim.claimId ||

        allocation.requestId !==
            sourceRequest.requestId
    ) {
        return 0;
    }

    const quantities = [
        claim.quantity,
        claim.deliveredQuantity,
        allocation.quantity,
        allocation.deliveredQuantity,
        sourceRequest.requiredQuantity,
        sourceRequest.committedQuantity,
        sourceRequest.deliveredQuantity
    ];

    if (
        !quantities.every(value =>
            Number.isSafeInteger(value) &&
            value >= 0
        ) ||

        claim.deliveredQuantity > claim.quantity ||

        allocation.deliveredQuantity >
            allocation.quantity ||

        allocation.quantity > claim.quantity ||

        allocation.deliveredQuantity >
            claim.deliveredQuantity
    ) {
        throw new Error("Inconsistent reallocation quantities");
    }

    const claimRemaining =
        claim.quantity - claim.deliveredQuantity;

    const allocationRemaining =
        allocation.quantity -
        allocation.deliveredQuantity;

    const excessCommitment =
        sourceRequest.status === "CANCELLED"
            ? sourceRequest.committedQuantity
            : calculateExcessCommitment(sourceRequest);

    return Math.min(
        claimRemaining,
        allocationRemaining,
        excessCommitment
    );
}


// Generate priority-based reallocation plan

function planReallocation({
    claim,
    allocation,
    sourceRequest,
    inventory,
    candidates,
    origin,
    maxDistanceKm = 25
}) {

    if (!isValidLocation(origin)) {
        throw new Error("Valid origin location is required");
    }

    if (
        !Number.isFinite(maxDistanceKm) ||
        maxDistanceKm <= 0
    ) {
        throw new Error("Invalid service area distance");
    }

    if (
        inventory.bundleId !== claim.bundleId ||

        inventory.itemType !== sourceRequest.itemType ||

        inventory.sizeCategory !== sourceRequest.sizeCategory
    ) {
        throw new Error("Inventory compatibility mismatch");
    }

    const transferableQuantity =
        calculateTransferableQuantity(
            claim,
            allocation,
            sourceRequest
        );

    const eligible = [];

    const seenRequestIds = new Set();


    // STEP 1: Filter eligible destinations

    for (const candidate of candidates) {

        const { request, shelter } = candidate;

        if (
            !request ||
            !shelter ||

            typeof request.requestId !== "string" ||

            request.requestId === sourceRequest.requestId ||

            seenRequestIds.has(request.requestId) ||

            request.status !== "OPEN" ||

            request.shelterId !== shelter.shelterId ||

            shelter.shelterId === sourceRequest.shelterId ||

            shelter.isActive !== true ||

            shelter.verificationStatus !== "VERIFIED" ||

            request.itemType !== inventory.itemType ||

            request.sizeCategory !== inventory.sizeCategory ||

            !Object.hasOwn(
                URGENCY_PRIORITY,
                request.urgency
            ) ||

            !isValidLocation(shelter)
        ) {
            continue;
        }

        const quantities = [
            request.requiredQuantity,
            request.committedQuantity,
            request.deliveredQuantity,
            request.remainingQuantity
        ];

        if (
            !quantities.every(value =>
                Number.isSafeInteger(value) &&
                value >= 0
            )
        ) {
            continue;
        }

        const remaining =
            calculateRemainingDemand(request);

        if (
            remaining <= 0 ||
            remaining !== request.remainingQuantity
        ) {
            continue;
        }

        const createdAt = Date.parse(request.createdAt);

        if (
            !Number.isFinite(createdAt) ||

            !Number.isSafeInteger(request.version) ||

            request.version < 1
        ) {
            continue;
        }

        const distanceKm =
            calculateDistanceKm(origin, shelter);

        if (distanceKm > maxDistanceKm) {
            continue;
        }

        seenRequestIds.add(request.requestId);

        eligible.push({
            requestId: request.requestId,

            shelterId: shelter.shelterId,

            shelterName: shelter.name,

            urgency: request.urgency,

            remainingQuantity: remaining,

            distanceKm,

            createdAt,

            requestVersion: request.version
        });
    }


    // STEP 2: Sort by deterministic priorities

    eligible.sort((a, b) =>

        URGENCY_PRIORITY[a.urgency] -
            URGENCY_PRIORITY[b.urgency] ||

        a.distanceKm - b.distanceKm ||

        a.createdAt - b.createdAt ||

        (
            a.requestId < b.requestId ? -1 :
            a.requestId > b.requestId ? 1 : 0
        )
    );


    // STEP 3: Greedily allocate transferable excess

    let remainingExcess = transferableQuantity;

    const recommendations = [];

    for (const destination of eligible) {

        if (remainingExcess === 0) {
            break;
        }

        const quantity = Math.min(
            remainingExcess,
            destination.remainingQuantity
        );

        recommendations.push({

            destinationRequestId:
                destination.requestId,

            shelterId:
                destination.shelterId,

            shelterName:
                destination.shelterName,

            quantity,

            urgency:
                destination.urgency,

            estimatedDistanceKm:
                Number(destination.distanceKm.toFixed(2)),

            expectedDestinationVersion:
                destination.requestVersion
        });

        remainingExcess -= quantity;
    }


    return {
        claimId: claim.claimId,

        sourceAllocationId:
            allocation.allocationId,

        sourceRequestId:
            sourceRequest.requestId,

        expectedClaimVersion:
            claim.version,

        expectedAllocationVersion:
            allocation.version,

        expectedSourceVersion:
            sourceRequest.version,

        transferableQuantity,

        proposedQuantity:
            transferableQuantity - remainingExcess,

        unallocatedExcess:
            remainingExcess,

        recommendations
    };
}


module.exports = {
    isValidLocation,
    calculateDistanceKm,
    calculateTransferableQuantity,
    planReallocation
};
