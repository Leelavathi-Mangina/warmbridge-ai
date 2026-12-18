
const {
    TransactWriteCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
    CLAIM_STATUS
} = require("../constants/claim");


// Atomically move reserved stock into transit
async function pickupClaimAtomically(
    claim,
    inventory,
    currentTime,
    client = docClient
) {

    const now = currentTime.toISOString();

    const quantity = claim.quantity;


    // Prepare updated claim
    const updatedClaim = {
        ...claim,
        status: CLAIM_STATUS.IN_TRANSIT,
        pickedUpAt: now,
        updatedAt: now,
        version: claim.version + 1
    };


    // Prepare pickup audit event
    const auditEvent = {
        eventId: `${claim.claimId}#PICKED_UP`,
        entityId: claim.claimId,
        entityType: "CLAIM",
        eventType: "CLAIM_PICKED_UP",
        performedBy: claim.volunteerId,
        bundleId: claim.bundleId,
        requestId: claim.requestId,
        quantity,
        previousStatus: CLAIM_STATUS.RESERVED,
        newStatus: CLAIM_STATUS.IN_TRANSIT,
        operationId: `${claim.claimId}#PICKUP`,
        timestamp: now
    };


    const command = new TransactWriteCommand({

        TransactItems: [

            // OPERATION 1: Update inventory
            {
                Update: {

                    TableName: TABLES.INVENTORY,

                    Key: {
                        bundleId: claim.bundleId
                    },

                    UpdateExpression:
                        "SET reservedQuantity = reservedQuantity - :q, " +
                        "inTransitQuantity = inTransitQuantity + :q, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(bundleId) AND " +
                        "reservedQuantity >= :q AND " +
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


            // OPERATION 2: Update claim
            {
                Update: {

                    TableName: TABLES.CLAIMS,

                    Key: {
                        claimId: claim.claimId
                    },

                    UpdateExpression:
                        "SET #status = :inTransit, " +
                        "pickedUpAt = :now, " +
                        "updatedAt = :now, " +
                        "#version = #version + :one",

                    ConditionExpression:
                        "attribute_exists(claimId) AND " +
                        "#status = :reserved AND " +
                        "#version = :expectedVersion AND " +
                        "volunteerId = :volunteerId AND " +
                        "expiresAt > :now",

                    ExpressionAttributeNames: {
                        "#status": "status",
                        "#version": "version"
                    },

                    ExpressionAttributeValues: {
                        ":inTransit": CLAIM_STATUS.IN_TRANSIT,
                        ":reserved": CLAIM_STATUS.RESERVED,
                        ":expectedVersion": claim.version,
                        ":volunteerId": claim.volunteerId,
                        ":now": now,
                        ":one": 1
                    }
                }
            },


            // OPERATION 3: Create audit event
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

    return updatedClaim;
}


module.exports = {
    pickupClaimAtomically
};
