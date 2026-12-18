
const {
    GetCommand,
    TransactWriteCommand
} = require("@aws-sdk/lib-dynamodb");

const { createHash } = require("node:crypto");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
    CLAIM_STATUS
} = require("../constants/claim");

const {
    REQUEST_STATUS
} = require("../constants/request");

const {
    ALLOCATION_STATUS
} = require("../constants/allocation");

const {
    deliverySchema
} = require("../schemas/delivery.schema");

const {
    idempotencyKeySchema
} = require("../schemas/claim.schema");


// Generate deterministic delivery operation ID
function generateDeliveryOperationId(
    volunteerId,
    idempotencyKey
) {

    const key =
        idempotencyKeySchema.parse(idempotencyKey);

    return createHash("sha256")
        .update(
            JSON.stringify([
                "CONFIRM_DELIVERY",
                volunteerId,
                key
            ])
        )
        .digest("hex");
}


// Generate fingerprint of delivery payload
function generateDeliveryFingerprint(input) {

    const data = deliverySchema.parse(input);

    return createHash("sha256")
        .update(
            JSON.stringify([
                data.claimId,
                data.allocationId,
                data.quantity
            ])
        )
        .digest("hex");
}


// Retrieve an existing delivery operation
async function getDeliveryEvent(
    operationId,
    client = docClient
) {

    const result = await client.send(
        new GetCommand({
            TableName: TABLES.AUDIT_EVENTS,

            Key: {
                eventId: `DELIVERY#${operationId}`
            },

            ConsistentRead: true
        })
    );

    return result.Item ?? null;
}


async function deliverAtomically(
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
        inventory,
        request,
        allocation
    } = records;

    const data = deliverySchema.parse(input);

    const quantity = data.quantity;
    const now = currentTime.toISOString();


    // Calculate updated quantities

    const newClaimDelivered =
        claim.deliveredQuantity + quantity;

    const newAllocationDelivered =
        allocation.deliveredQuantity + quantity;

    const newRequestDelivered =
        request.deliveredQuantity + quantity;

    const newRequestCommitted =
        request.committedQuantity - quantity;

    const newRequestRemaining =
        Math.max(
            0,
            request.requiredQuantity -
            newRequestDelivered -
            newRequestCommitted
        );


    // Determine updated statuses

    const newClaimStatus =
        newClaimDelivered === claim.quantity
            ? CLAIM_STATUS.DELIVERED
            : CLAIM_STATUS.IN_TRANSIT;

    const newAllocationStatus =
        newAllocationDelivered === allocation.quantity
            ? ALLOCATION_STATUS.DELIVERED
            : ALLOCATION_STATUS.ACTIVE;

    const newRequestStatus =
        newRequestDelivered >= request.requiredQuantity
            ? REQUEST_STATUS.FULFILLED
            : REQUEST_STATUS.OPEN;


    // Store the original operation result
    // for safe idempotent replay

    const deliveryResult = {

        operationId,

        claimId: claim.claimId,

        allocationId: allocation.allocationId,

        requestId: request.requestId,

        deliveredQuantity: quantity,

        claimDeliveredQuantity: newClaimDelivered,

        allocationDeliveredQuantity:
            newAllocationDelivered,

        requestDeliveredQuantity:
            newRequestDelivered,

        claimStatus: newClaimStatus,

        allocationStatus: newAllocationStatus,

        requestStatus: newRequestStatus,

        deliveredAt: now
    };


    // Prepare deterministic audit event

    const auditEvent = {

        eventId: `DELIVERY#${operationId}`,

        entityId: claim.claimId,

        entityType: "CLAIM",

        eventType: "DELIVERY_CONFIRMED",

        performedBy: volunteerId,

        bundleId: claim.bundleId,

        requestId: request.requestId,

        allocationId: allocation.allocationId,

        quantity,

        previousStatus: claim.status,

        newStatus: newClaimStatus,

        operationId,

        fingerprint,

        result: deliveryResult,

        timestamp: now
    };


    // Construct atomic transaction

    const command = new TransactWriteCommand({

        TransactItems: [

            // OPERATION 1:
            // Move inventory from transit to delivered

            {
                Update: {

                    TableName: TABLES.INVENTORY,

                    Key: {
                        bundleId: claim.bundleId
                    },

                    UpdateExpression:
                        "SET inTransitQuantity = inTransitQuantity - :q, " +
                        "deliveredQuantity = deliveredQuantity + :q, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(bundleId) AND " +
                        "inTransitQuantity >= :q AND " +
                        "#version = :expectedVersion",

                    ExpressionAttributeNames: {
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {
                        ":q": quantity,
                        ":one": 1,
                        ":now": now,
                        ":expectedVersion": inventory.version
                    }
                }
            },


            // OPERATION 2:
            // Convert shelter commitment into delivery

            {
                Update: {

                    TableName: TABLES.REQUESTS,

                    Key: {
                        requestId: request.requestId
                    },

                    UpdateExpression:
                        "SET committedQuantity = committedQuantity - :q, " +
                        "deliveredQuantity = deliveredQuantity + :q, " +
                        "remainingQuantity = :remaining, " +
                        "#status = :newStatus, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(requestId) AND " +
                        "#status = :open AND " +
                        "committedQuantity >= :q AND " +
                        "deliveredQuantity <= :maxDeliveredBefore AND " +
                        "#version = :expectedVersion",

                    ExpressionAttributeNames: {
                        "#status": "status",
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": quantity,

                        ":remaining": newRequestRemaining,

                        ":newStatus": newRequestStatus,

                        ":open": REQUEST_STATUS.OPEN,

                        ":maxDeliveredBefore":
                            request.requiredQuantity - quantity,

                        ":one": 1,

                        ":now": now,

                        ":expectedVersion": request.version
                    }
                }
            },


            // OPERATION 3:
            // Update physical claim progress

            {
                Update: {

                    TableName: TABLES.CLAIMS,

                    Key: {
                        claimId: claim.claimId
                    },

                    UpdateExpression:
                        "SET deliveredQuantity = deliveredQuantity + :q, " +
                        "#status = :newStatus, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(claimId) AND " +
                        "#status = :inTransit AND " +
                        "volunteerId = :volunteerId AND " +
                        "deliveredQuantity <= :maxDeliveredBefore AND " +
                        "#version = :expectedVersion",

                    ExpressionAttributeNames: {
                        "#status": "status",
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": quantity,

                        ":newStatus": newClaimStatus,

                        ":inTransit": CLAIM_STATUS.IN_TRANSIT,

                        ":volunteerId": volunteerId,

                        ":maxDeliveredBefore":
                            claim.quantity - quantity,

                        ":one": 1,

                        ":now": now,

                        ":expectedVersion": claim.version
                    }
                }
            },


            // OPERATION 4:
            // Update individual shelter allocation

            {
                Update: {

                    TableName: TABLES.CLAIM_ALLOCATIONS,

                    Key: {
                        allocationId: allocation.allocationId
                    },

                    UpdateExpression:
                        "SET deliveredQuantity = deliveredQuantity + :q, " +
                        "#status = :newStatus, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(allocationId) AND " +
                        "#status = :active AND " +
                        "claimId = :claimId AND " +
                        "requestId = :requestId AND " +
                        "deliveredQuantity <= :maxDeliveredBefore AND " +
                        "#version = :expectedVersion",

                    ExpressionAttributeNames: {
                        "#status": "status",
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {

                        ":q": quantity,

                        ":newStatus": newAllocationStatus,

                        ":active": ALLOCATION_STATUS.ACTIVE,

                        ":claimId": claim.claimId,

                        ":requestId": request.requestId,

                        ":maxDeliveredBefore":
                            allocation.quantity - quantity,

                        ":one": 1,

                        ":now": now,

                        ":expectedVersion": allocation.version
                    }
                }
            },


            // OPERATION 5:
            // Store audit event and idempotency result

            {
                Put: {

                    TableName: TABLES.AUDIT_EVENTS,

                    Item: auditEvent,

                    ConditionExpression:
                        "attribute_not_exists(eventId)"
                }
            }
        ]
    });


    await client.send(command);

    return deliveryResult;
}


module.exports = {
    generateDeliveryOperationId,
    generateDeliveryFingerprint,
    getDeliveryEvent,
    deliverAtomically
};
