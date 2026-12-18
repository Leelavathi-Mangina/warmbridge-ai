
const test = require("node:test");
const assert = require("node:assert/strict");

const TABLES = require("../backend/config/tables");

const {
    calculateDistanceKm,
    calculateTransferableQuantity,
    planReallocation
} = require("../backend/utils/reallocationPlanner");

const {
    reallocationSchema
} = require("../backend/schemas/reallocation.schema");

const {
    generateReallocationOperationId,
    generateReallocationFingerprint,
    reallocateAtomically
} = require("../backend/repositories/reallocation.repository");

const {
    getReallocationOptions,
    confirmReallocation
} = require("../backend/services/reallocation.service");


// Test fixtures

function createFixture() {

    const volunteerId = "volunteer-001";

    const idempotencyKey = "reallocation-key-001";

    const claim = {
        claimId: "claim-001",
        volunteerId,
        bundleId: "bundle-001",
        requestId: "request-A",
        quantity: 30,
        deliveredQuantity: 0,
        status: "IN_TRANSIT",
        version: 2
    };

    const allocation = {
        allocationId: "allocation-001",
        claimId: claim.claimId,
        requestId: "request-A",
        quantity: 30,
        deliveredQuantity: 0,
        status: "ACTIVE",
        version: 1
    };

    const inventory = {
        bundleId: "bundle-001",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        condition: "GOOD",
        totalQuantity: 100,
        availableQuantity: 70,
        reservedQuantity: 0,
        inTransitQuantity: 30,
        deliveredQuantity: 0,
        version: 3
    };

    const sourceRequest = {
        requestId: "request-A",
        shelterId: "shelter-A",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 10,
        committedQuantity: 30,
        deliveredQuantity: 0,
        remainingQuantity: 0,
        status: "OPEN",
        urgency: "HIGH",
        version: 3,
        createdAt: "2026-12-18T08:00:00.000Z"
    };

    const destinationRequest = {
        requestId: "request-B",
        shelterId: "shelter-B",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 15,
        committedQuantity: 0,
        deliveredQuantity: 0,
        remainingQuantity: 15,
        status: "OPEN",
        urgency: "HIGH",
        version: 1,
        createdAt: "2026-12-18T09:00:00.000Z"
    };

    const sourceShelter = {
        shelterId: "shelter-A",
        name: "Shelter A",
        latitude: 17.385,
        longitude: 78.4867,
        isActive: true,
        verificationStatus: "VERIFIED"
    };

    const destinationShelter = {
        shelterId: "shelter-B",
        name: "Shelter B",
        latitude: 17.410,
        longitude: 78.490,
        isActive: true,
        verificationStatus: "VERIFIED"
    };

    const thirdRequest = {
        ...destinationRequest,
        requestId: "request-C",
        shelterId: "shelter-C",
        requiredQuantity: 20,
        remainingQuantity: 20,
        urgency: "MEDIUM"
    };

    const thirdShelter = {
        ...destinationShelter,
        shelterId: "shelter-C",
        name: "Shelter C",
        latitude: 17.390,
        longitude: 78.490
    };

    const candidates = [
        {
            request: thirdRequest,
            shelter: thirdShelter
        },
        {
            request: destinationRequest,
            shelter: destinationShelter
        }
    ];

    const input = {
        claimId: claim.claimId,
        sourceAllocationId: allocation.allocationId,
        destinationRequestId: destinationRequest.requestId,
        quantity: 15,
        expectedClaimVersion: 2,
        expectedAllocationVersion: 1,
        expectedSourceVersion: 3,
        expectedDestinationVersion: 1
    };

    const commands = [];

    const client = {
        send: async command => {
            commands.push(command);
            return {};
        }
    };

    const dependencies = {

        getClaimById: async () => claim,

        getAllocationById: async () => allocation,

        getInventoryById: async () => inventory,

        getRequestById: async id => {

            if (id === sourceRequest.requestId) {
                return sourceRequest;
            }

            if (id === destinationRequest.requestId) {
                return destinationRequest;
            }

            if (id === thirdRequest.requestId) {
                return thirdRequest;
            }

            return null;
        },

        getShelterById: async id => {

            if (id === sourceShelter.shelterId) {
                return sourceShelter;
            }

            if (id === destinationShelter.shelterId) {
                return destinationShelter;
            }

            if (id === thirdShelter.shelterId) {
                return thirdShelter;
            }

            return null;
        },

        getReallocationEvent: async () => null,

        reallocateAtomically: async (...args) =>
            reallocateAtomically(...args, client),

        now: () =>
            new Date("2026-12-18T13:00:00.000Z")
    };

    return {
        volunteerId,
        idempotencyKey,
        claim,
        allocation,
        inventory,
        sourceRequest,
        destinationRequest,
        sourceShelter,
        destinationShelter,
        thirdRequest,
        thirdShelter,
        candidates,
        input,
        commands,
        dependencies
    };
}


function executeReallocation(fixture) {

    return confirmReallocation(
        fixture.input,
        fixture.volunteerId,
        fixture.idempotencyKey,
        fixture.dependencies
    );
}


function executePlanner(fixture) {

    return planReallocation({
        claim: fixture.claim,
        allocation: fixture.allocation,
        inventory: fixture.inventory,
        sourceRequest: fixture.sourceRequest,
        candidates: fixture.candidates,
        origin: fixture.sourceShelter
    });
}


function matchesError(statusCode, code) {

    return error =>
        error.statusCode === statusCode &&
        error.code === code;
}


// SECTION 1: Schema and mathematical utilities

test("accepts valid reallocation input", () => {

    const fixture = createFixture();

    assert.deepEqual(
        reallocationSchema.parse(fixture.input),
        fixture.input
    );
});


test("rejects invalid quantities and versions", () => {

    const { input } = createFixture();

    for (const quantity of [-1, 0, 1.5, 100001]) {

        assert.throws(() =>
            reallocationSchema.parse({
                ...input,
                quantity
            })
        );
    }

    assert.throws(() =>
        reallocationSchema.parse({
            ...input,
            expectedClaimVersion: 0
        })
    );
});


test("calculates Haversine distance correctly", () => {

    const origin = {
        latitude: 0,
        longitude: 0
    };

    assert.equal(
        calculateDistanceKm(origin, origin),
        0
    );

    const distance = calculateDistanceKm(origin, {
        latitude: 0,
        longitude: 1
    });

    assert.ok(
        Math.abs(distance - 111.195) < 0.01
    );
});


test("limits transfer by claim allocation and excess", () => {

    const fixture = createFixture();

    assert.equal(
        calculateTransferableQuantity(
            fixture.claim,
            fixture.allocation,
            fixture.sourceRequest
        ),
        20
    );

    fixture.allocation.quantity = 12;

    assert.equal(
        calculateTransferableQuantity(
            fixture.claim,
            fixture.allocation,
            fixture.sourceRequest
        ),
        12
    );
});


// SECTION 2: Greedy recommendation algorithm

test("prioritizes urgency and splits excess across shelters", () => {

    const fixture = createFixture();

    const result = executePlanner(fixture);

    assert.equal(result.transferableQuantity, 20);
    assert.equal(result.proposedQuantity, 20);
    assert.equal(result.unallocatedExcess, 0);

    assert.deepEqual(
        result.recommendations.map(item => ({
            requestId: item.destinationRequestId,
            quantity: item.quantity
        })),
        [
            {
                requestId: "request-B",
                quantity: 15
            },
            {
                requestId: "request-C",
                quantity: 5
            }
        ]
    );
});


test("prioritizes shorter distance when urgency matches", () => {

    const fixture = createFixture();

    fixture.thirdRequest.urgency = "HIGH";

    const result = executePlanner(fixture);

    assert.equal(
        result.recommendations[0].destinationRequestId,
        "request-C"
    );
});


test("uses oldest request and stable ID for tie breaking", () => {

    const fixture = createFixture();

    fixture.thirdRequest.urgency = "HIGH";

    fixture.thirdShelter.latitude =
        fixture.destinationShelter.latitude;

    fixture.thirdShelter.longitude =
        fixture.destinationShelter.longitude;

    fixture.thirdRequest.createdAt =
        "2026-12-18T07:00:00.000Z";

    let result = executePlanner(fixture);

    assert.equal(
        result.recommendations[0].destinationRequestId,
        "request-C"
    );

    fixture.thirdRequest.createdAt =
        fixture.destinationRequest.createdAt;

    result = executePlanner(fixture);

    assert.equal(
        result.recommendations[0].destinationRequestId,
        "request-B"
    );
});


test("excludes incompatible and unverified shelters", () => {

    const fixture = createFixture();

    fixture.destinationRequest.itemType = "JACKET";

    fixture.thirdShelter.verificationStatus = "PENDING";

    const result = executePlanner(fixture);

    assert.equal(result.recommendations.length, 0);
    assert.equal(result.unallocatedExcess, 20);
});


test("excludes destinations outside service area", () => {

    const fixture = createFixture();

    fixture.destinationShelter.latitude = 28.6139;
    fixture.destinationShelter.longitude = 77.2090;

    const result = executePlanner(fixture);

    assert.ok(
        result.recommendations.every(item =>
            item.destinationRequestId !== "request-B"
        )
    );
});


test("preserves excess when no alternative demand exists", () => {

    const fixture = createFixture();

    fixture.candidates = [];

    const result = executePlanner(fixture);

    assert.equal(result.proposedQuantity, 0);
    assert.equal(result.unallocatedExcess, 20);
    assert.equal(fixture.commands.length, 0);
});


test("does not count duplicate candidate requests twice", () => {

    const fixture = createFixture();

    fixture.candidates = [
        fixture.candidates[1],
        fixture.candidates[1]
    ];

    const result = executePlanner(fixture);

    assert.equal(result.recommendations.length, 1);
    assert.equal(result.proposedQuantity, 15);
    assert.equal(result.unallocatedExcess, 5);
});


test("recommendation service performs no database writes", async () => {

    const fixture = createFixture();

    const result = await getReallocationOptions(
        {
            claimId: fixture.claim.claimId,
            sourceAllocationId:
                fixture.allocation.allocationId
        },
        fixture.volunteerId,
        fixture.candidates,
        fixture.dependencies
    );

    assert.equal(result.proposedQuantity, 20);
    assert.equal(fixture.commands.length, 0);
});


// SECTION 3: Atomic transaction correctness

test("reallocation creates seven atomic operations", async () => {

    const fixture = createFixture();

    const result = await executeReallocation(fixture);

    assert.equal(result.replayed, false);
    assert.equal(fixture.commands.length, 1);

    const items =
        fixture.commands[0].input.TransactItems;

    assert.equal(items.length, 7);

    assert.equal(items[0].Update.TableName, TABLES.REQUESTS);
    assert.equal(items[1].Update.TableName, TABLES.REQUESTS);

    assert.equal(
        items[2].Update.TableName,
        TABLES.CLAIM_ALLOCATIONS
    );

    assert.equal(
        items[3].Put.TableName,
        TABLES.CLAIM_ALLOCATIONS
    );

    assert.equal(items[4].Update.TableName, TABLES.CLAIMS);
    assert.equal(items[5].Put.TableName, TABLES.AUDIT_EVENTS);

    assert.equal(
        items[6].ConditionCheck.TableName,
        TABLES.SHELTERS
    );
});


test("preserves total commitment and allocation quantity", async () => {

    const fixture = createFixture();

    const { reallocation } =
        await executeReallocation(fixture);

    assert.equal(
        reallocation.sourceCommittedQuantity +
        reallocation.destinationCommittedQuantity,
        30
    );

    assert.equal(
        reallocation.sourceAllocationQuantity +
        reallocation.transferredQuantity,
        30
    );

    assert.equal(reallocation.sourceCommittedQuantity, 15);
    assert.equal(reallocation.destinationCommittedQuantity, 15);
    assert.equal(reallocation.destinationRemainingQuantity, 0);
});


test("does not modify physical inventory during reallocation", async () => {

    const fixture = createFixture();

    const before = structuredClone(fixture.inventory);

    await executeReallocation(fixture);

    const items =
        fixture.commands[0].input.TransactItems;

    assert.ok(
        items.every(item => {

            const operation = Object.values(item)[0];

            return operation.TableName !== TABLES.INVENTORY;
        })
    );

    assert.deepEqual(fixture.inventory, before);
});


test("protects destination capacity and request version", async () => {

    const fixture = createFixture();

    await executeReallocation(fixture);

    const update =
        fixture.commands[0].input.TransactItems[1].Update;

    assert.ok(
        update.ConditionExpression.includes(
            "remainingQuantity >= :q"
        )
    );

    assert.ok(
        update.ConditionExpression.includes(
            "#version = :expectedVersion"
        )
    );
});


test("protects destination shelter eligibility atomically", async () => {

    const fixture = createFixture();

    await executeReallocation(fixture);

    const condition =
        fixture.commands[0].input.TransactItems[6]
            .ConditionCheck;

    assert.ok(
        condition.ConditionExpression.includes(
            "isActive = :active"
        )
    );

    assert.ok(
        condition.ConditionExpression.includes(
            "verificationStatus = :verified"
        )
    );
});


test("closes original allocation when entirely transferred", async () => {

    const fixture = createFixture();

    fixture.sourceRequest.requiredQuantity = 0;
    fixture.sourceRequest.status = "FULFILLED";

    fixture.destinationRequest.requiredQuantity = 30;
    fixture.destinationRequest.remainingQuantity = 30;

    fixture.input.quantity = 30;

    const { reallocation } =
        await executeReallocation(fixture);

    assert.equal(reallocation.sourceAllocationQuantity, 0);

    assert.equal(
        reallocation.sourceAllocationStatus,
        "CANCELLED"
    );
});


test("preserves delivered quantity when transferring remaining allocation", async () => {

    const fixture = createFixture();

    fixture.claim.deliveredQuantity = 10;
    fixture.allocation.deliveredQuantity = 10;

    fixture.inventory.inTransitQuantity = 20;
    fixture.inventory.deliveredQuantity = 10;

    fixture.sourceRequest.deliveredQuantity = 10;
    fixture.sourceRequest.committedQuantity = 20;
    fixture.sourceRequest.status = "FULFILLED";

    fixture.destinationRequest.requiredQuantity = 20;
    fixture.destinationRequest.remainingQuantity = 20;

    fixture.input.quantity = 20;

    const { reallocation } =
        await executeReallocation(fixture);

    assert.equal(reallocation.sourceAllocationQuantity, 10);

    assert.equal(
        reallocation.sourceAllocationStatus,
        "DELIVERED"
    );
});


// SECTION 4: Safety and authorization

test("rejects reallocation by another volunteer", async () => {

    const fixture = createFixture();

    fixture.volunteerId = "volunteer-002";

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(403, "CLAIM_ACCESS_DENIED")
    );
});


test("rejects reallocation before physical pickup", async () => {

    const fixture = createFixture();

    fixture.claim.status = "RESERVED";

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );
});


test("rejects identical source and destination", async () => {

    const fixture = createFixture();

    fixture.input.destinationRequestId = "request-A";

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "SAME_DESTINATION")
    );
});


test("rejects stale recommendation versions", async () => {

    const fixture = createFixture();

    fixture.destinationRequest.version = 2;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "STALE_REALLOCATION_PLAN")
    );

    assert.equal(fixture.commands.length, 0);
});


test("rejects transfer exceeding source excess", async () => {

    const fixture = createFixture();

    fixture.input.quantity = 21;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "TRANSFERABLE_QUANTITY_EXCEEDED")
    );
});


test("rejects insufficient destination demand", async () => {

    const fixture = createFixture();

    fixture.input.quantity = 16;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "INSUFFICIENT_DESTINATION_DEMAND")
    );
});


test("rejects incompatible destination item type", async () => {

    const fixture = createFixture();

    fixture.destinationRequest.itemType = "JACKET";

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "ITEM_COMPATIBILITY_MISMATCH")
    );
});


test("rejects inactive destination shelter", async () => {

    const fixture = createFixture();

    fixture.destinationShelter.isActive = false;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "SHELTER_NOT_ELIGIBLE")
    );
});


test("rejects destination outside service radius", async () => {

    const fixture = createFixture();

    fixture.destinationShelter.latitude = 28.6139;
    fixture.destinationShelter.longitude = 77.2090;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "DESTINATION_OUTSIDE_SERVICE_AREA")
    );
});


// SECTION 5: Idempotency and concurrency

test("reallocation operation ID is deterministic and volunteer scoped", () => {

    const fixture = createFixture();

    const first = generateReallocationOperationId(
        fixture.volunteerId,
        fixture.idempotencyKey
    );

    const second = generateReallocationOperationId(
        fixture.volunteerId,
        fixture.idempotencyKey
    );

    const different = generateReallocationOperationId(
        "volunteer-002",
        fixture.idempotencyKey
    );

    assert.equal(first, second);
    assert.notEqual(first, different);
});


test("changed payload produces different fingerprint", () => {

    const fixture = createFixture();

    assert.notEqual(
        generateReallocationFingerprint(fixture.input),

        generateReallocationFingerprint({
            ...fixture.input,
            quantity: 10
        })
    );
});


test("duplicate reallocation returns original result without another write", async () => {

    const fixture = createFixture();

    const first = await executeReallocation(fixture);

    const event =
        fixture.commands[0].input.TransactItems[5].Put.Item;

    fixture.dependencies.getReallocationEvent =
        async () => event;

    const second = await executeReallocation(fixture);

    assert.equal(second.replayed, true);

    assert.deepEqual(
        second.reallocation,
        first.reallocation
    );

    assert.equal(fixture.commands.length, 1);
});


test("rejects reused key with changed transfer quantity", async () => {

    const fixture = createFixture();

    await executeReallocation(fixture);

    const event =
        fixture.commands[0].input.TransactItems[5].Put.Item;

    fixture.dependencies.getReallocationEvent =
        async () => event;

    fixture.input.quantity = 10;

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "IDEMPOTENCY_KEY_REUSED")
    );
});


test("recovers successful reallocation after lost response", async () => {

    const fixture = createFixture();

    const original =
        fixture.dependencies.reallocateAtomically;

    let savedEvent = null;

    fixture.dependencies.getReallocationEvent =
        async () => savedEvent;

    fixture.dependencies.reallocateAtomically =
        async (...args) => {

            await original(...args);

            savedEvent =
                fixture.commands[0].input
                    .TransactItems[5].Put.Item;

            throw new Error("Simulated lost response");
        };

    const result = await executeReallocation(fixture);

    assert.equal(result.replayed, true);
    assert.equal(result.reallocation.transferredQuantity, 15);
    assert.equal(fixture.commands.length, 1);
});


test("rejects concurrent modification without automatic retry", async () => {

    const fixture = createFixture();

    let attempts = 0;

    fixture.dependencies.reallocateAtomically =
        async () => {

            attempts++;

            const error =
                new Error("Concurrent modification");

            error.name = "TransactionCanceledException";

            error.CancellationReasons = [
                { Code: "ConditionalCheckFailed" }
            ];

            throw error;
        };

    await assert.rejects(
        executeReallocation(fixture),
        matchesError(409, "REALLOCATION_CONFLICT")
    );

    assert.equal(attempts, 1);
});
