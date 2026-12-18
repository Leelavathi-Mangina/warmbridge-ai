
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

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
    getClaimById
} = require("../repositories/claim.repository");

const {
    reserveClaim
} = require("../services/reservation.service");

const {
    generateClaimId
} = require("../utils/idempotency");

const {
    isInventoryConsistent
} = require("../utils/inventoryInvariant");


// Read an individual database record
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


// Main integration test
async function runIdempotencyIntegrationTest() {

    const testId = randomUUID();

    const volunteerId = `test-volunteer-${testId}`;

    const idempotencyKey = randomUUID();

    const claimId = generateClaimId(
        volunteerId,
        idempotencyKey
    );

    const allocationId = `${claimId}#1`;
    const eventId = `${claimId}#RESERVED`;

    const passedChecks = [];

    let failure = null;
    let finalState = null;


    // Create temporary inventory
    const inventory = createInventoryRecord({
        collectionPointId: `test-point-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        condition: "GOOD",
        quantity: 100
    });


    // Create temporary shelter request
    const request = createRequestRecord({
        shelterId: `test-shelter-${testId}`,
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 80,
        urgency: "HIGH"
    });


    // Original reservation payload
    const payload = {
        bundleId: inventory.bundleId,
        requestId: request.requestId,
        quantity: 30
    };


    // Records belonging only to this test
    const cleanupTargets = [
        {
            TableName: TABLES.AUDIT_EVENTS,
            Key: { eventId }
        },
        {
            TableName: TABLES.CLAIM_ALLOCATIONS,
            Key: { allocationId }
        },
        {
            TableName: TABLES.CLAIMS,
            Key: { claimId }
        },
        {
            TableName: TABLES.REQUESTS,
            Key: { requestId: request.requestId }
        },
        {
            TableName: TABLES.INVENTORY,
            Key: { bundleId: inventory.bundleId }
        }
    ];


    // Read all five transaction records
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

            getClaimById(claimId),

            readRecord(
                TABLES.CLAIM_ALLOCATIONS,
                { allocationId }
            ),

            readRecord(
                TABLES.AUDIT_EVENTS,
                { eventId }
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

        // TEST 1: Prepare database records
        await saveInventory(inventory);
        await saveRequest(request);

        passedChecks.push(
            "Temporary test records created"
        );


        // TEST 2: First reservation
        const firstResult = await reserveClaim(
            payload,
            volunteerId,
            idempotencyKey
        );

        assert.equal(firstResult.replayed, false);
        assert.equal(firstResult.claim.claimId, claimId);
        assert.equal(firstResult.claim.quantity, 30);
        assert.equal(firstResult.claim.status, "RESERVED");

        passedChecks.push(
            "First reservation created successfully"
        );


        // Capture database state after first reservation
        const originalState = await readSnapshot();

        for (const record of Object.values(originalState)) {
            assert.ok(record);
        }

        assert.equal(originalState.inventory.version, 2);
        assert.equal(originalState.request.version, 2);


        // TEST 3: Repeat the same request
        const replayResult = await reserveClaim(
            payload,
            volunteerId,
            idempotencyKey
        );

        assert.equal(replayResult.replayed, true);
        assert.equal(replayResult.claim.claimId, claimId);

        assert.deepEqual(
            replayResult.claim,
            firstResult.claim
        );

        passedChecks.push(
            "Duplicate request returned existing claim"
        );


        // TEST 4: Verify replay caused no database changes
        const stateAfterReplay = await readSnapshot();

        assert.deepEqual(
            stateAfterReplay,
            originalState
        );

        passedChecks.push(
            "Replay did not modify transaction records"
        );


        // TEST 5: Same key with a different quantity
        await assert.rejects(
            () => reserveClaim(
                {
                    ...payload,
                    quantity: 40
                },
                volunteerId,
                idempotencyKey
            ),
            (error) => {
                assert.equal(error.statusCode, 409);

                assert.equal(
                    error.code,
                    "IDEMPOTENCY_KEY_REUSED"
                );

                return true;
            }
        );

        passedChecks.push(
            "Same key with changed payload rejected"
        );


        // TEST 6: Rejected request caused no changes
        const finalRecords = await readSnapshot();

        assert.deepEqual(
            finalRecords,
            originalState
        );

        passedChecks.push(
            "Rejected request did not modify database"
        );


        // TEST 7: Verify inventory consistency
        const finalInventory = finalRecords.inventory;

        assert.equal(finalInventory.totalQuantity, 100);
        assert.equal(finalInventory.availableQuantity, 70);
        assert.equal(finalInventory.reservedQuantity, 30);
        assert.equal(finalInventory.inTransitQuantity, 0);
        assert.equal(finalInventory.deliveredQuantity, 0);
        assert.equal(finalInventory.version, 2);

        assert.equal(
            isInventoryConsistent(finalInventory),
            true
        );

        passedChecks.push(
            "Inventory quantities and version are correct"
        );


        // TEST 8: Verify shelter demand
        const finalRequest = finalRecords.request;

        assert.equal(finalRequest.requiredQuantity, 80);
        assert.equal(finalRequest.remainingQuantity, 50);
        assert.equal(finalRequest.committedQuantity, 30);
        assert.equal(finalRequest.deliveredQuantity, 0);
        assert.equal(finalRequest.version, 2);

        passedChecks.push(
            "Shelter demand and version are correct"
        );


        // TEST 9: Verify original reservation records
        assert.equal(finalRecords.claim.claimId, claimId);
        assert.equal(finalRecords.claim.quantity, 30);
        assert.equal(finalRecords.claim.version, 1);

        assert.equal(
            finalRecords.allocation.allocationId,
            allocationId
        );

        assert.equal(finalRecords.allocation.quantity, 30);
        assert.equal(finalRecords.allocation.version, 1);

        assert.equal(
            finalRecords.auditEvent.eventType,
            "CLAIM_RESERVED"
        );

        assert.equal(
            finalRecords.auditEvent.quantity,
            30
        );

        passedChecks.push(
            "Original claim, allocation and audit preserved"
        );


        finalState = {
            inventory: {
                total: finalInventory.totalQuantity,
                available: finalInventory.availableQuantity,
                reserved: finalInventory.reservedQuantity,
                version: finalInventory.version
            },

            request: {
                required: finalRequest.requiredQuantity,
                remaining: finalRequest.remainingQuantity,
                committed: finalRequest.committedQuantity,
                version: finalRequest.version
            },

            firstRequestReplayed: firstResult.replayed,

            duplicateRequestReplayed: replayResult.replayed,

            sameClaimId:
                firstResult.claim.claimId ===
                replayResult.claim.claimId,

            changedPayloadRejected: true,

            transactionRecordsUnchanged: true
        };

    } catch (error) {

        console.error("Idempotency integration test failed:", error);

        failure = {
            name: error.name,
            message: error.message,
            code: error.code ?? null
        };

    }


    // Cleanup all temporary records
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

        testName: "Idempotency Integration Test",

        database: "Amazon DynamoDB",

        testId,

        passedChecks,

        totalPassedChecks: passedChecks.length,

        finalState,

        failure,

        cleanupSuccessful,

        cleanupFailures
    };
}


module.exports.handler = async () => {
    return await runIdempotencyIntegrationTest();
};
