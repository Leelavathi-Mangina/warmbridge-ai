
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const {
    GetCommand,
    DeleteCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
    createInventoryRecord
} = require("../services/inventory.service");

const {
    createRequestRecord
} = require("../services/request.service");

const {
    saveInventory,
    getInventoryById
} = require("../repositories/inventory.repository");

const {
    saveRequest,
    getRequestById
} = require("../repositories/request.repository");

const {
    reserveClaim
} = require("../services/reservation.service");

const {
    generateClaimId
} = require("../utils/idempotency");

const {
    isInventoryConsistent
} = require("../utils/inventoryInvariant");


const VOLUNTEER_COUNT = 100;
const STOCK_QUANTITY = 100;
const BATCH_SIZE = 20;


// Expected business errors for competing reservations
const EXPECTED_CONFLICT_CODES = new Set([
    "INSUFFICIENT_STOCK",
    "INSUFFICIENT_DEMAND",
    "RESERVATION_CONFLICT"
]);


// Read a database record
async function readRecord(TableName, Key) {

    const result = await docClient.send(
        new GetCommand({
            TableName,
            Key,
            ConsistentRead: true
        })
    );

    return result.Item ?? null;
}


// Execute verification and cleanup operations in batches
async function processInBatches(items, operation) {

    const results = [];

    for (
        let index = 0;
        index < items.length;
        index += BATCH_SIZE
    ) {

        const batch = items.slice(
            index,
            index + BATCH_SIZE
        );

        const batchResults = await Promise.allSettled(
            batch.map((item) =>
                Promise.resolve().then(() => operation(item))
            )
        );

        results.push(...batchResults);
    }

    return results;
}


// Main concurrency integration test
async function runConcurrencyIntegrationTest() {

    const testId = randomUUID();

    const passedChecks = [];

    let failure = null;
    let finalState = null;
    let attemptSummary = null;


    // Create isolated test inventory
    const inventory = createInventoryRecord({
        collectionPointId: `test-point-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        condition: "GOOD",
        quantity: STOCK_QUANTITY
    });


    // Create isolated shelter request
    const request = createRequestRecord({
        shelterId: `test-shelter-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: STOCK_QUANTITY,
        urgency: "HIGH"
    });


    // Every volunteer requests the entire bundle
    const payload = {
        bundleId: inventory.bundleId,
        requestId: request.requestId,
        quantity: STOCK_QUANTITY
    };


    // Generate 100 independent volunteer identities
    const volunteers = Array.from(
        { length: VOLUNTEER_COUNT },
        (_, index) => {

            const volunteerId =
                `test-volunteer-${testId}-${index + 1}`;

            const idempotencyKey = randomUUID();

            const claimId = generateClaimId(
                volunteerId,
                idempotencyKey
            );

            return {
                volunteerId,
                idempotencyKey,
                claimId
            };
        }
    );


    // All possible reservation records for this test
    const recordTargets = volunteers.flatMap(
        (volunteer) => [

            {
                TableName: TABLES.CLAIMS,
                Key: {
                    claimId: volunteer.claimId
                },
                recordType: "claim",
                claimId: volunteer.claimId
            },

            {
                TableName: TABLES.CLAIM_ALLOCATIONS,
                Key: {
                    allocationId: `${volunteer.claimId}#1`
                },
                recordType: "allocation",
                claimId: volunteer.claimId
            },

            {
                TableName: TABLES.AUDIT_EVENTS,
                Key: {
                    eventId: `${volunteer.claimId}#RESERVED`
                },
                recordType: "audit",
                claimId: volunteer.claimId
            }
        ]
    );


    // Cleanup includes every possible temporary record
    const cleanupTargets = [

        ...recordTargets,

        {
            TableName: TABLES.REQUESTS,
            Key: {
                requestId: request.requestId
            }
        },

        {
            TableName: TABLES.INVENTORY,
            Key: {
                bundleId: inventory.bundleId
            }
        }
    ];


    try {

        // TEST 1: Create initial database records
        await saveInventory(inventory);
        await saveRequest(request);

        passedChecks.push(
            "Temporary inventory and request created"
        );


        // TEST 2: Execute all 100 reservation attempts
        const startTime = performance.now();

        const results = await Promise.allSettled(
            volunteers.map((volunteer) =>
                reserveClaim(
                    payload,
                    volunteer.volunteerId,
                    volunteer.idempotencyKey
                )
            )
        );

        const durationMs = Number(
            (performance.now() - startTime).toFixed(2)
        );

        assert.equal(
            results.length,
            VOLUNTEER_COUNT
        );

        passedChecks.push(
            "All 100 reservation attempts completed"
        );


        // Classify successful and failed attempts
        const successful = [];
        const expectedConflicts = [];
        const unexpectedFailures = [];

        const conflictBreakdown = {};


        results.forEach((result, index) => {

            const volunteer = volunteers[index];

            if (result.status === "fulfilled") {

                successful.push({
                    volunteer,
                    result: result.value
                });

                return;
            }

            const error = result.reason;

            const code = error?.code ?? "UNKNOWN_ERROR";

            const statusCode = error?.statusCode ?? null;


            if (
                statusCode === 409 &&
                EXPECTED_CONFLICT_CODES.has(code)
            ) {

                expectedConflicts.push({
                    volunteerId: volunteer.volunteerId,
                    code
                });

                conflictBreakdown[code] =
                    (conflictBreakdown[code] ?? 0) + 1;

            } else {

                unexpectedFailures.push({
                    volunteerId: volunteer.volunteerId,
                    name: error?.name ?? "UnknownError",
                    code,
                    statusCode,
                    message: error?.message ?? String(error)
                });
            }
        });


        attemptSummary = {
            totalAttempts: results.length,
            successful: successful.length,
            expectedConflicts: expectedConflicts.length,
            unexpectedFailures: unexpectedFailures.length,
            conflictBreakdown,
            unexpectedErrorDetails: unexpectedFailures,
            reservationDurationMs: durationMs
        };


        // TEST 3: Exactly one successful volunteer
        assert.equal(successful.length, 1);

        const winner = successful[0];

        assert.equal(winner.result.replayed, false);

        assert.equal(
            winner.result.claim.claimId,
            winner.volunteer.claimId
        );

        assert.equal(
            winner.result.claim.quantity,
            STOCK_QUANTITY
        );

        passedChecks.push(
            "Exactly one new reservation succeeded"
        );


        // TEST 4: Remaining volunteers rejected correctly
        assert.equal(
            expectedConflicts.length,
            VOLUNTEER_COUNT - 1
        );

        passedChecks.push(
            "Exactly 99 expected business conflicts"
        );


        // TEST 5: No unexpected errors
        assert.equal(unexpectedFailures.length, 0);

        passedChecks.push(
            "Zero unexpected reservation errors"
        );


        // Read final inventory and shelter demand
        const [
            finalInventory,
            finalRequest
        ] = await Promise.all([

            getInventoryById(inventory.bundleId),

            getRequestById(request.requestId)
        ]);

        assert.ok(finalInventory);
        assert.ok(finalRequest);


        // TEST 6: Verify final inventory quantities
        assert.equal(
            finalInventory.totalQuantity,
            STOCK_QUANTITY
        );

        assert.equal(
            finalInventory.availableQuantity,
            0
        );

        assert.equal(
            finalInventory.reservedQuantity,
            STOCK_QUANTITY
        );

        assert.equal(finalInventory.inTransitQuantity, 0);
        assert.equal(finalInventory.deliveredQuantity, 0);

        passedChecks.push(
            "Final inventory quantities are correct"
        );


        // TEST 7: Verify inventory invariant
        assert.equal(
            isInventoryConsistent(finalInventory),
            true
        );

        passedChecks.push(
            "Inventory invariant preserved"
        );


        // TEST 8: Verify shelter demand
        assert.equal(
            finalRequest.requiredQuantity,
            STOCK_QUANTITY
        );

        assert.equal(finalRequest.remainingQuantity, 0);

        assert.equal(
            finalRequest.committedQuantity,
            STOCK_QUANTITY
        );

        assert.equal(finalRequest.deliveredQuantity, 0);

        passedChecks.push(
            "Shelter demand quantities are correct"
        );


        // TEST 9: Only one successful version increment
        assert.equal(finalInventory.version, 2);
        assert.equal(finalRequest.version, 2);

        passedChecks.push(
            "Inventory and request versions incremented once"
        );


        // Inspect all 300 possible transaction records
        const recordResults = await processInBatches(
            recordTargets,
            (target) =>
                readRecord(
                    target.TableName,
                    target.Key
                )
        );


        // TEST 10: All database verification reads succeeded
        const readFailures = recordResults.filter(
            (result) => result.status === "rejected"
        );

        assert.equal(
            readFailures.length,
            0,
            `Verification read failures: ${JSON.stringify(
                readFailures.map((result) =>
                    String(result.reason)
                )
            )}`
        );

        passedChecks.push(
            "All 300 reservation record reads succeeded"
        );


        const existingRecords = recordResults
            .map((result, index) => ({
                target: recordTargets[index],
                record: result.value
            }))
            .filter(({ record }) => record !== null);


        const claims = existingRecords.filter(
            ({ target }) =>
                target.recordType === "claim"
        );

        const allocations = existingRecords.filter(
            ({ target }) =>
                target.recordType === "allocation"
        );

        const auditEvents = existingRecords.filter(
            ({ target }) =>
                target.recordType === "audit"
        );


        // TEST 11: Exactly one claim exists
        assert.equal(claims.length, 1);

        assert.equal(
            claims[0].record.claimId,
            winner.volunteer.claimId
        );

        assert.equal(
            claims[0].record.volunteerId,
            winner.volunteer.volunteerId
        );

        assert.equal(
            claims[0].record.quantity,
            STOCK_QUANTITY
        );

        assert.equal(
            claims[0].record.status,
            "RESERVED"
        );

        passedChecks.push(
            "Exactly one valid claim exists"
        );


        // TEST 12: Exactly one allocation exists
        assert.equal(allocations.length, 1);

        assert.equal(
            allocations[0].record.claimId,
            winner.volunteer.claimId
        );

        assert.equal(
            allocations[0].record.requestId,
            request.requestId
        );

        assert.equal(
            allocations[0].record.quantity,
            STOCK_QUANTITY
        );

        assert.equal(
            allocations[0].record.status,
            "ACTIVE"
        );

        passedChecks.push(
            "Exactly one valid allocation exists"
        );


        // TEST 13: Exactly one audit event exists
        assert.equal(auditEvents.length, 1);

        assert.equal(
            auditEvents[0].record.entityId,
            winner.volunteer.claimId
        );

        assert.equal(
            auditEvents[0].record.eventType,
            "CLAIM_RESERVED"
        );

        assert.equal(
            auditEvents[0].record.quantity,
            STOCK_QUANTITY
        );

        passedChecks.push(
            "Exactly one valid reservation audit exists"
        );


        // TEST 14: No partial records from rejected attempts
        assert.equal(existingRecords.length, 3);

        assert.ok(
            existingRecords.every(
                ({ target }) =>
                    target.claimId === winner.volunteer.claimId
            )
        );

        passedChecks.push(
            "No partial records from rejected volunteers"
        );


        finalState = {

            inventory: {
                total: finalInventory.totalQuantity,
                available: finalInventory.availableQuantity,
                reserved: finalInventory.reservedQuantity,
                inTransit: finalInventory.inTransitQuantity,
                delivered: finalInventory.deliveredQuantity,
                version: finalInventory.version
            },

            request: {
                required: finalRequest.requiredQuantity,
                remaining: finalRequest.remainingQuantity,
                committed: finalRequest.committedQuantity,
                delivered: finalRequest.deliveredQuantity,
                version: finalRequest.version
            },

            reservationRecords: {
                claims: claims.length,
                allocations: allocations.length,
                auditEvents: auditEvents.length,
                inspectedRecords: recordTargets.length
            },

            winner: {
                volunteerId: winner.volunteer.volunteerId,
                claimId: winner.volunteer.claimId
            },

            inventoryInvariantPreserved: true,

            noPartialReservationRecords: true
        };

    } catch (error) {

        console.error(
            "Concurrency integration test failed:",
            error
        );

        failure = {
            name: error.name,
            message: error.message,
            code: error.code ?? null
        };
    }


    // Cleanup every possible temporary record in batches
    const cleanupResults = await processInBatches(
        cleanupTargets,
        (target) =>
            docClient.send(
                new DeleteCommand({
                    TableName: target.TableName,
                    Key: target.Key
                })
            )
    );


    const cleanupFailures = cleanupResults
        .map((result, index) => ({
            result,
            target: cleanupTargets[index]
        }))
        .filter(({ result }) =>
            result.status === "rejected"
        )
        .map(({ result, target }) => ({
            table: target.TableName,
            key: target.Key,
            message: String(result.reason)
        }));


    const cleanupSuccessful =
        cleanupFailures.length === 0;


    return {

        success: failure === null && cleanupSuccessful,

        testName: "100 Volunteer Concurrency Integration Test",

        database: "Amazon DynamoDB",

        testId,

        attemptSummary,

        passedChecks,

        totalPassedChecks: passedChecks.length,

        finalState,

        failure,

        cleanupSuccessful,

        cleanupTargetsProcessed: cleanupResults.length,

        cleanupFailures
    };
}


module.exports.handler = async () => {
    return await runConcurrencyIntegrationTest();
};
