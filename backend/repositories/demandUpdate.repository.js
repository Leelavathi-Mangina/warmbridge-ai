
const {
    TransactWriteCommand
} = require("@aws-sdk/lib-dynamodb");

const { randomUUID } = require("node:crypto");

const docClient = require("../config/dynamodb");

const TABLES = require("../config/tables");

const {
    REQUEST_STATUS
} = require("../constants/request");

const {
    calculateRemainingDemand,
    calculateExcessCommitment
} = require("../utils/requestDemand");


async function updateDemandAtomically(
    request,
    requiredQuantity,
    actorId,
    currentTime,
    client = docClient
) {

    const now = currentTime.toISOString();

    const updatedRequest = {
        ...request,

        requiredQuantity,

        status:
            requiredQuantity === request.deliveredQuantity
                ? REQUEST_STATUS.FULFILLED
                : REQUEST_STATUS.OPEN,

        version: request.version + 1,

        updatedAt: now
    };

    updatedRequest.remainingQuantity =
        calculateRemainingDemand(updatedRequest);

    const excessCommitment =
        calculateExcessCommitment(updatedRequest);

    const operationId = randomUUID();

    const auditEvent = {
        eventId: `DEMAND_UPDATE#${operationId}`,

        entityId: request.requestId,

        entityType: "SHELTER_REQUEST",

        eventType: "SHELTER_DEMAND_UPDATED",

        performedBy: actorId,

        requestId: request.requestId,

        previousRequiredQuantity:
            request.requiredQuantity,

        newRequiredQuantity:
            requiredQuantity,

        committedQuantity:
            request.committedQuantity,

        deliveredQuantity:
            request.deliveredQuantity,

        excessCommitment,

        previousStatus: request.status,

        newStatus: updatedRequest.status,

        operationId,

        timestamp: now
    };


    const command = new TransactWriteCommand({

        TransactItems: [

            // Update shelter requirement

            {
                Update: {

                    TableName: TABLES.REQUESTS,

                    Key: {
                        requestId: request.requestId
                    },

                    UpdateExpression:
                        "SET requiredQuantity = :required, " +
                        "remainingQuantity = :remaining, " +
                        "#status = :newStatus, " +
                        "#version = #version + :one, " +
                        "updatedAt = :now",

                    ConditionExpression:
                        "attribute_exists(requestId) AND " +
                        "#version = :expectedVersion AND " +
                        "#status <> :cancelled AND " +
                        "deliveredQuantity <= :required",

                    ExpressionAttributeNames: {
                        "#version": "version",
                        "#status": "status"
                    },

                    ExpressionAttributeValues: {

                        ":required": requiredQuantity,

                        ":remaining":
                            updatedRequest.remainingQuantity,

                        ":newStatus":
                            updatedRequest.status,

                        ":expectedVersion":
                            request.version,

                        ":cancelled":
                            REQUEST_STATUS.CANCELLED,

                        ":one": 1,

                        ":now": now
                    }
                }
            },

            // Record audit history atomically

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

    return {
        request: updatedRequest,

        excessCommitment,

        reallocationRequired:
            excessCommitment > 0,
            operationId
    };
}


module.exports = {
    updateDemandAtomically
};
