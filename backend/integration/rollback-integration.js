
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const {
    GetCommand,
    PutCommand,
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
    createReservationRecords
} = require("../services/claim.service");

const {
    saveInventory,
    getInventoryById
} = require("../repositories/inventory.repository");

const {
    saveRequest,
    getRequestById
} = require("../repositories/request.repository");

const {
    getClaimById,
    reserveClaimAtomically
} = require("../repositories/claim.repository");

const {
    isInventoryConsistent
} = require("../utils/inventoryInvariant");


// Strongly consistent database read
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


// Main rollback integration test
async function runRollbackIntegrationTest() {

    const testId = randomUUID();

    const volunteerId = `test-volunteer-${testId}`;
    const idempotencyKey = randomUUID();

    const passedChecks = [];

    let failure = null;
    let finalState = null;
    let transactionError = null;


    // Prepare temporary inventory
    const inventory = createInventoryRecord({
        collectionPointId: `test-point-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        condition: "GOOD",
        quantity: 100
    });


    // Prepare temporary shelter request
    const request = createRequestRecord({
        shelterId: `test-shelter-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 80,
        urgency: "HIGH"
    });


    // Generate the proposed reservation records
    const records = createReservationRecords(
        {
            bundleId: inventory.bundleId,
            requestId: request.requestId,
            quantity: 30
        },
        volunteerId,
        idempotencyKey
    );

    const { claim, allocation, auditEvent } = records;


    // Deliberately conflicting audit record
    const conflictingAuditEvent = {
        ...auditEvent,
        eventType: "TEST_AUDIT_COLLISION",
        testMarker: testId
    };


    // Cleanup targets belong only to this test
    const cleanupTargets = [
        {
            TableName: TABLES.AUDIT_EVENTS,
            Key: {
                eventId: auditEvent.eventId
            }
        },
        {
            TableName: TABLES.CLAIM_ALLOCATIONS,
            Key: {
                allocationId: allocation.allocationId
            }
        },
        {
            TableName: TABLES.CLAIMS,
            Key: {
                claimId: claim.claimId
            }
        },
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


    // Read the five relevant database records
    async function readSnapshot() {

        const [
            inventoryRecord,
            requestRecord,
            claimRecord,
            allocationRecord,
            auditRecord
        ] = await Promise.all([

            getInventoryById(inventory.bundleId),

            getRequestById(request.requestId),

            getClaimById(claim.claimId),

            readRecord(
                TABLES.CLAIM_ALLOCATIONS,
                {
                    allocationId: allocation.allocationId
                }
            ),

            readRecord(
                TABLES.AUDIT_EVENTS,
                {
                    eventId: auditEvent.eventId
                }
            )
        ]);

        return {
            inventory: inventoryRecord,
            request: requestRecord,
            claim: claimRecord,
            allocation: allocationRecord,
            auditEvent: auditRecord
        };
    }


    try {

        // TEST 1: Create initial database records
        await saveInventory(inventory);
        await saveRequest(request);

        passedChecks.push(
            "Temporary inventory and request created"
        );


        // TEST 2: Insert conflicting audit record
        await docClient.send(
            new PutCommand({
                TableName: TABLES.AUDIT_EVENTS,
                Item: conflictingAuditEvent,
                ConditionExpression:
                    "attribute_not_exists(eventId)"
            })
        );

        passedChecks.push(
            "Conflicting audit record inserted"
        );


        // TEST 3: Verify initial database state
        const before = await readSnapshot();

        assert.deepEqual(
            before.inventory,
            inventory
        );

        assert.deepEqual(
            before.request,
            request
        );

        assert.equal(before.claim, null);
        assert.equal(before.allocation, null);

        assert.deepEqual(
            before.auditEvent,
            conflictingAuditEvent
        );

        passedChecks.push(
            "Initial database state verified"
        );


        // TEST 4: Execute transaction and expect failure
        await assert.rejects(

            () => reserveClaimAtomically(
                records,
                before.inventory,
                before.request
            ),

            (error) => {

                assert.equal(
                    error.name,
                    "TransactionCanceledException"
                );

                const reasons =
                    error.CancellationReasons ?? [];

                transactionError = {
                    name: error.name,
                    message: error.message,
                    cancellationReasons: reasons
                };

                // Confirm the fifth operation failed
                assert.equal(reasons.length, 5);

                assert.equal(
                    reasons[4].Code,
                    "ConditionalCheckFailed"
                );

                // Confirm no other operation reported failure
                for (let index = 0; index < 4; index++) {

                    assert.equal(
                        reasons[index].Code,
                        "None"
                    );
                }

                return true;
            }
        );

        passedChecks.push(
            "Transaction cancelled due to audit condition failure"
        );


        // Read database after failed transaction
        const after = await readSnapshot();


        // TEST 5: Inventory unchanged
        assert.deepEqual(
            after.inventory,
            before.inventory
        );

        assert.equal(
            after.inventory.availableQuantity,
            100
        );

        assert.equal(
            after.inventory.reservedQuantity,
            0
        );

        assert.equal(after.inventory.version, 1);

        assert.equal(
            isInventoryConsistent(after.inventory),
            true
        );

        passedChecks.push(
            "Inventory update was not committed"
        );


        // TEST 6: Shelter demand unchanged
        assert.deepEqual(
            after.request,
            before.request
        );

        assert.equal(
            after.request.remainingQuantity,
            80
        );

        assert.equal(
            after.request.committedQuantity,
            0
        );

        assert.equal(after.request.version, 1);

        passedChecks.push(
            "Shelter demand update was not committed"
        );


        // TEST 7: Claim not created
        assert.equal(after.claim, null);

        passedChecks.push(
            "Claim creation was not committed"
        );


        // TEST 8: Allocation not created
        assert.equal(after.allocation, null);

        passedChecks.push(
            "Allocation creation was not committed"
        );


        // TEST 9: Original audit record preserved
        assert.deepEqual(
            after.auditEvent,
            conflictingAuditEvent
        );

        passedChecks.push(
            "Pre-existing audit record preserved"
        );


        // TEST 10: Complete database state unchanged
        assert.deepEqual(after, before);

        passedChecks.push(
            "All five inspected records remain unchanged"
        );


        finalState = {

            inventory: {
                total: after.inventory.totalQuantity,
                available: after.inventory.availableQuantity,
                reserved: after.inventory.reservedQuantity,
                version: after.inventory.version
            },

            request: {
                required: after.request.requiredQuantity,
                remaining: after.request.remainingQuantity,
                committed: after.request.committedQuantity,
                version: after.request.version
            },

            claimCreated: after.claim !== null,

            allocationCreated: after.allocation !== null,

            auditEventType: after.auditEvent.eventType,

            originalAuditPreserved: true,

            inventoryInvariantPreserved: true,

            databaseStateUnchanged: true
        };

    } catch (error) {

        console.error(
            "Rollback integration test failed:",
            error
        );

        failure = {
            name: error.name,
            message: error.message,
            code: error.code ?? null
        };
    }


    // Remove temporary test records
    const cleanupResults = await Promise.allSettled(
        cleanupTargets.map((target) =>
            docClient.send(new DeleteCommand(target))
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

        testName: "Transaction Rollback Integration Test",

        database: "Amazon DynamoDB",

        testId,

        transactionError,

        passedChecks,

        totalPassedChecks: passedChecks.length,

        finalState,

        failure,

        cleanupSuccessful,

        cleanupFailures
    };
}


module.exports.handler = async () => {
    return await runRollbackIntegrationTest();
};
