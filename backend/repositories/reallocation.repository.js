
const {
    GetCommand,
    TransactWriteCommand
} = require("@aws-sdk/lib-dynamodb");

const { createHash } = require("node:crypto");

const docClient = require("../config/dynamodb");

const TABLES = require("../config/tables");

const {
    reallocationSchema
} = require("../schemas/reallocation.schema");

const {
    idempotencyKeySchema
} = require("../schemas/claim.schema");

const {
    calculateRemainingDemand
} = require("../utils/requestDemand");


// Generate deterministic operation ID

function generateReallocationOperationId(
    volunteerId,
    idempotencyKey
) {
    const key =
        idempotencyKeySchema.parse(idempotencyKey);

    return createHash("sha256")
        .update(JSON.stringify([
            "REALLOCATE_CLAIM",
            volunteerId,
            key
        ]))
        .digest("hex");
}


// Generate payload fingerprint

function generateReallocationFingerprint(input) {

    const data = reallocationSchema.parse(input);

    return createHash("sha256")
        .update(JSON.stringify([
            data.claimId,
            data.sourceAllocationId,
            data.destinationRequestId,
            data.quantity,
            data.expectedClaimVersion,
            data.expectedAllocationVersion,
            data.expectedSourceVersion,
            data.expectedDestinationVersion
        ]))
        .digest("hex");
}


// Retrieve previous operation for idempotency

async function getReallocationEvent(
    operationId,
    client = docClient
) {

    const response = await client.send(
        new GetCommand({
            TableName: TABLES.AUDIT_EVENTS,

            Key: {
                eventId: `REALLOCATION#${operationId}`
            },

            ConsistentRead: true
        })
    );

    return response.Item ?? null;
}


// Retrieve shelter eligibility information

async function getShelterById(
    shelterId,
    client = docClient
) {

    const response = await client.send(
        new GetCommand({
            TableName: TABLES.SHELTERS,

            Key: {
                shelterId
            },

            ConsistentRead: true
        })
    );

    return response.Item ?? null;
}


// Execute atomic reallocation

async function reallocateAtomically(
    records,
    input,
    volunteerId,
    operationId,
    fingerprint,
    currentTime,
    client = docClient
) {

    const {
        claim,
        allocation,
        sourceRequest,
        destinationRequest,
        destinationShelter
    } = records;

    const data = reallocationSchema.parse(input);

    const q = data.quantity;

    const now = currentTime.toISOString();


    // STEP 1: Calculate new commitments

    const sourceCommitted =
        sourceRequest.committedQuantity - q;

    const destinationCommitted =
        destinationRequest.committedQuantity + q;

    const sourceRemaining =
        sourceRequest.status === "CANCELLED"
            ? 0
            : calculateRemainingDemand({
                ...sourceRequest,

                committedQuantity: sourceCommitted
            });

    const destinationRemaining =
        calculateRemainingDemand({
            ...destinationRequest,

            committedQuantity: destinationCommitted
        });


    // STEP 2: Calculate updated source allocation

    const sourceAllocationQuantity =
        allocation.quantity - q;

    const sourceAllocationStatus =
        sourceAllocationQuantity ===
            allocation.deliveredQuantity

            ? allocation.deliveredQuantity > 0
                ? "DELIVERED"
                : "CANCELLED"

            : "ACTIVE";


    // STEP 3: Create destination allocation

    const newAllocation = {

        allocationId: `${claim.claimId}#R#${operationId}`,

        claimId: claim.claimId,

        requestId: destinationRequest.requestId,

        quantity: q,

        deliveredQuantity: 0,

        status: "ACTIVE",

        version: 1,

        createdAt: now,

        updatedAt: now
    };


    // STEP 4: Prepare operation result

    const result = {

        operationId,

        claimId: claim.claimId,

        sourceAllocationId:
            allocation.allocationId,

        destinationAllocationId:
            newAllocation.allocationId,

        sourceRequestId:
            sourceRequest.requestId,

        destinationRequestId:
            destinationRequest.requestId,

        transferredQuantity: q,

        sourceAllocationQuantity,

        sourceAllocationStatus,

        sourceCommittedQuantity:
            sourceCommitted,

        destinationCommittedQuantity:
            destinationCommitted,

        sourceRemainingQuantity:
            sourceRemaining,

        destinationRemainingQuantity:
            destinationRemaining,

        claimVersion: claim.version + 1,

        sourceAllocationVersion:
            allocation.version + 1,

        sourceRequestVersion:
            sourceRequest.version + 1,

        destinationRequestVersion:
            destinationRequest.version + 1,

        reallocatedAt: now
    };


    // STEP 5: Prepare audit event

    const auditEvent = {

        eventId: `REALLOCATION#${operationId}`,

        entityId: claim.claimId,

        entityType: "CLAIM",

        eventType: "CLAIM_REALLOCATED",

        performedBy: volunteerId,

        bundleId: claim.bundleId,

        sourceRequestId:
            sourceRequest.requestId,

        destinationRequestId:
            destinationRequest.requestId,

        sourceAllocationId:
            allocation.allocationId,

        destinationAllocationId:
            newAllocation.allocationId,

        quantity: q,

        previousStatus: "IN_TRANSIT",

        newStatus: "IN_TRANSIT",

        operationId,

        fingerprint,

        result,

        timestamp: now
    };


    // STEP 6: Execute one atomic transaction

    const command = new TransactWriteCommand({

        TransactItems: [

            // Operation 1: Reduce source commitment

            {
                Update: {

                    TableName: TABLES.REQUESTS,

                    Key: {
                        requestId: sourceRequest.requestId
                    },

                    UpdateExpression:
                        "SET committedQuantity = committedQuantity - :q, " +
                        "remainingQuantity = :remaining, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(requestId) AND " +
                        "#version = :expectedVersion AND " +
                        "committedQuantity >= :q",

                    ExpressionAttributeNames: {
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": q,

                        ":remaining": sourceRemaining,

                        ":expectedVersion":
                            sourceRequest.version,

                        ":one": 1,

                        ":now": now
                    }
                }
            },


            // Operation 2: Increase destination commitment

            {
                Update: {

                    TableName: TABLES.REQUESTS,

                    Key: {
                        requestId:
                            destinationRequest.requestId
                    },

                    UpdateExpression:
                        "SET committedQuantity = committedQuantity + :q, " +
                        "remainingQuantity = remainingQuantity - :q, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(requestId) AND " +
                        "#status = :open AND " +
                        "remainingQuantity >= :q AND " +
                        "#version = :expectedVersion",

                    ExpressionAttributeNames: {

                        "#status": "status",

                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": q,

                        ":open": "OPEN",

                        ":expectedVersion":
                            destinationRequest.version,

                        ":one": 1,

                        ":now": now
                    }
                }
            },


            // Operation 3: Reduce original allocation

            {
                Update: {

                    TableName: TABLES.CLAIM_ALLOCATIONS,

                    Key: {
                        allocationId:
                            allocation.allocationId
                    },

                    UpdateExpression:
                        "SET quantity = quantity - :q, " +
                        "#status = :newStatus, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(allocationId) AND " +
                        "#status = :active AND " +
                        "#version = :expectedVersion AND " +
                        "claimId = :claimId AND " +
                        "requestId = :requestId AND " +
                        "quantity >= :minimumQuantity",

                    ExpressionAttributeNames: {

                        "#status": "status",

                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": q,

                        ":active": "ACTIVE",

                        ":newStatus":
                            sourceAllocationStatus,

                        ":expectedVersion":
                            allocation.version,

                        ":claimId": claim.claimId,

                        ":requestId":
                            sourceRequest.requestId,

                        ":minimumQuantity":
                            allocation.deliveredQuantity + q,

                        ":one": 1,

                        ":now": now
                    }
                }
            },


            // Operation 4: Create destination allocation

            {
                Put: {

                    TableName:
                        TABLES.CLAIM_ALLOCATIONS,

                    Item: newAllocation,

                    ConditionExpression:
                        "attribute_not_exists(allocationId)"
                }
            },


            // Operation 5: Protect claim ownership and state

            {
                Update: {

                    TableName: TABLES.CLAIMS,

                    Key: {
                        claimId: claim.claimId
                    },

                    UpdateExpression:
                        "SET #version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(claimId) AND " +
                        "#status = :inTransit AND " +
                        "volunteerId = :volunteerId AND " +
                        "#version = :expectedVersion AND " +
                        "deliveredQuantity <= :maxDeliveredBefore",

                    ExpressionAttributeNames: {

                        "#status": "status",

                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":inTransit": "IN_TRANSIT",

                        ":volunteerId": volunteerId,

                        ":expectedVersion":
                            claim.version,

                        ":maxDeliveredBefore":
                            claim.quantity - q,

                        ":one": 1,

                        ":now": now
                    }
                }
            },


            // Operation 6: Save audit event

            {
                Put: {

                    TableName: TABLES.AUDIT_EVENTS,

                    Item: auditEvent,

                    ConditionExpression:
                        "attribute_not_exists(eventId)"
                }
            },


            // Operation 7: Verify destination shelter

            {
                ConditionCheck: {

                    TableName: TABLES.SHELTERS,

                    Key: {
                        shelterId:
                            destinationShelter.shelterId
                    },

                    ConditionExpression:
                        "attribute_exists(shelterId) AND " +
                        "isActive = :active AND " +
                        "verificationStatus = :verified AND " +
                        "latitude = :latitude AND " +
                        "longitude = :longitude",

                    ExpressionAttributeValues: {

                        ":active": true,

                        ":verified": "VERIFIED",

                        ":latitude":
                            destinationShelter.latitude,

                        ":longitude":
                            destinationShelter.longitude
                    }
                }
            }
        ]
    });

    await client.send(command);

    return result;
}


module.exports = {
    generateReallocationOperationId,
    generateReallocationFingerprint,
    getReallocationEvent,
    getShelterById,
    reallocateAtomically
};
