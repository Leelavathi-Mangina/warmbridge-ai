
const AppError = require("../utils/AppError");

const {
    demandUpdateSchema
} = require("../schemas/demandUpdate.schema");

const {
    REQUEST_STATUS
} = require("../constants/request");

const {
    getRequestById
} = require("../repositories/request.repository");

const {
    updateDemandAtomically
} = require("../repositories/demandUpdate.repository");

const {
    calculateRemainingDemand,
    calculateExcessCommitment
} = require("../utils/requestDemand");


const defaultDependencies = {
    getRequestById,

    updateDemandAtomically,

    now: () => new Date()
};


async function updateShelterDemand(
    input,
    actor,
    dependencies = defaultDependencies
) {

    // Validate trusted actor identity

    if (
        !actor ||
        typeof actor.userId !== "string" ||
        !actor.userId.trim()
    ) {
        throw new AppError(
            "Authentication required",
            401,
            "UNAUTHENTICATED"
        );
    }


    // Validate permitted role

    if (
        !["COORDINATOR", "SHELTER"].includes(actor.role)
    ) {
        throw new AppError(
            "Demand modification is not permitted",
            403,
            "DEMAND_UPDATE_FORBIDDEN"
        );
    }


    const data = demandUpdateSchema.parse(input);


    // Retrieve latest shelter request

    const request =
        await dependencies.getRequestById(
            data.requestId
        );

    if (!request) {
        throw new AppError(
            "Shelter request not found",
            404,
            "REQUEST_NOT_FOUND"
        );
    }


    // Shelter representatives can modify
    // only their own shelter requests

    if (
        actor.role === "SHELTER" &&
        (
            !actor.shelterId ||
            actor.shelterId !== request.shelterId
        )
    ) {
        throw new AppError(
            "You do not own this shelter request",
            403,
            "REQUEST_ACCESS_DENIED"
        );
    }


    // Cancelled requests cannot be reopened

    if (
        request.status === REQUEST_STATUS.CANCELLED
    ) {
        throw new AppError(
            "Cancelled request cannot be modified",
            409,
            "REQUEST_CANCELLED"
        );
    }


    // Validate existing database record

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
        ) ||

        !Number.isSafeInteger(request.version) ||

        request.version < 1 ||

        ![
            REQUEST_STATUS.OPEN,
            REQUEST_STATUS.FULFILLED
        ].includes(request.status) ||

        request.remainingQuantity !==
            calculateRemainingDemand(request)
    ) {
        throw new AppError(
            "Shelter request is inconsistent",
            500,
            "REQUEST_INCONSISTENT"
        );
    }


    // Prevent stale updates

    if (
        data.expectedVersion !== request.version
    ) {
        throw new AppError(
            "Request changed. Refresh and try again.",
            409,
            "STALE_REQUEST_VERSION"
        );
    }


    // Never erase actual delivery history

    if (
        data.requiredQuantity <
        request.deliveredQuantity
    ) {
        throw new AppError(
            "Requirement cannot be below delivered quantity",
            409,
            "REQUIREMENT_BELOW_DELIVERED"
        );
    }


    // Avoid unnecessary database writes

    if (
        data.requiredQuantity ===
        request.requiredQuantity
    ) {

        const excessCommitment =
            calculateExcessCommitment(request);

        return {
            request,

            excessCommitment,

            reallocationRequired:
                excessCommitment > 0,

            changed: false
        };
    }


    // Execute atomic demand update

    try {

        const result =
            await dependencies.updateDemandAtomically(
                request,
                data.requiredQuantity,
                actor.userId,
                dependencies.now()
            );

        return {
            ...result,
            changed: true
        };

    } catch (error) {

        const reasons =
            error.CancellationReasons ?? [];

        const conflict =
            error.name === "TransactionConflictException" ||

            (
                error.name === "TransactionCanceledException" &&

                reasons.some(reason =>
                    reason.Code === "ConditionalCheckFailed" ||
                    reason.Code === "TransactionConflict"
                ) &&

                reasons.every(reason =>
                    reason.Code === "None" ||
                    reason.Code === "ConditionalCheckFailed" ||
                    reason.Code === "TransactionConflict"
                )
            );

        if (conflict) {

            throw new AppError(
                "Request changed. Refresh and try again.",
                409,
                "DEMAND_UPDATE_CONFLICT"
            );
        }

        throw error;
    }
}


module.exports = {
    updateShelterDemand
};
