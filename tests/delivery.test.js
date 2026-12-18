
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    deliverySchema
} = require("../backend/schemas/delivery.schema");

const {
    generateDeliveryOperationId,
    generateDeliveryFingerprint,
    deliverAtomically
} = require("../backend/repositories/delivery.repository");

const {
    confirmDelivery
} = require("../backend/services/delivery.service");

const TABLES = require("../backend/config/tables");


function createFixture() {

    const volunteerId = "volunteer-001";

    const key = "delivery-operation-001";

    const input = {
        claimId: "claim-001",
        allocationId: "claim-001#1",
        quantity: 10
    };

    const claim = {
        claimId: "claim-001",
        volunteerId,
        bundleId: "bundle-001",
        requestId: "request-001",
        quantity: 30,
        deliveredQuantity: 0,
        status: "IN_TRANSIT",
        version: 2
    };

    const inventory = {
        bundleId: "bundle-001",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        totalQuantity: 100,
        availableQuantity: 70,
        reservedQuantity: 0,
        inTransitQuantity: 30,
        deliveredQuantity: 0,
        version: 3
    };

    const request = {
        requestId: "request-001",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 80,
        committedQuantity: 30,
        deliveredQuantity: 0,
        remainingQuantity: 50,
        status: "OPEN",
        version: 2
    };

    const allocation = {
        allocationId: "claim-001#1",
        claimId: "claim-001",
        requestId: "request-001",
        quantity: 30,
        deliveredQuantity: 0,
        status: "ACTIVE",
        version: 1
    };

    const records = {
        claim,
        inventory,
        request,
        allocation
    };

    const currentTime =
        new Date("2026-12-18T10:15:00.000Z");

    const commands = [];

    const client = {
        send: async (command) => {
            commands.push(command);
            return {};
        }
    };

    const calls = {
        writes: 0,
        sleeps: 0
    };

    const dependencies = {

        getClaimById: async () => claim,

        getInventoryById: async () => inventory,

        getRequestById: async () => request,

        getAllocationById: async () => allocation,

        getDeliveryEvent: async () => null,

        deliverAtomically: async (...args) => {

            calls.writes++;

            return deliverAtomically(
                ...args,
                client
            );
        },

        now: () => currentTime,

        sleep: async () => {
            calls.sleeps++;
        }
    };

    return {
        volunteerId,
        key,
        input,
        records,
        currentTime,
        commands,
        client,
        calls,
        dependencies
    };
}


function executeDelivery(fixture) {

    return confirmDelivery(
        fixture.input,
        fixture.volunteerId,
        fixture.key,
        fixture.dependencies
    );
}


function matchesError(statusCode, code) {

    return error =>
        error.statusCode === statusCode &&
        error.code === code;
}


function createConflictError() {

    const error = new Error("Transaction conflict");

    error.name = "TransactionCanceledException";

    error.CancellationReasons = [
        { Code: "ConditionalCheckFailed" }
    ];

    return error;
}


test("accepts valid delivery input", () => {

    const { input } = createFixture();

    assert.deepEqual(
        deliverySchema.parse(input),
        input
    );
});


test("rejects invalid delivery quantities", () => {

    const { input } = createFixture();

    for (const quantity of [0, -1, 1.5]) {

        assert.throws(() =>
            deliverySchema.parse({
                ...input,
                quantity
            })
        );
    }
});


test("rejects client-controlled delivery status", () => {

    const { input } = createFixture();

    assert.throws(() =>
        deliverySchema.parse({
            ...input,
            status: "DELIVERED"
        })
    );
});


test("delivery operation ID is deterministic and volunteer scoped", () => {

    const key = "delivery-operation-001";

    const first =
        generateDeliveryOperationId("volunteer-001", key);

    const second =
        generateDeliveryOperationId("volunteer-001", key);

    const other =
        generateDeliveryOperationId("volunteer-002", key);

    assert.equal(first, second);

    assert.notEqual(first, other);
});


test("changed delivery quantity changes fingerprint", () => {

    const { input } = createFixture();

    assert.notEqual(
        generateDeliveryFingerprint(input),
        generateDeliveryFingerprint({
            ...input,
            quantity: 20
        })
    );
});


test("delivery creates five atomic database operations", async () => {

    const fixture = createFixture();

    await executeDelivery(fixture);

    const items =
        fixture.commands[0].input.TransactItems;

    assert.equal(items.length, 5);

    assert.deepEqual(
        items.map(item =>
            item.Update?.TableName ??
            item.Put?.TableName
        ),
        [
            TABLES.INVENTORY,
            TABLES.REQUESTS,
            TABLES.CLAIMS,
            TABLES.CLAIM_ALLOCATIONS,
            TABLES.AUDIT_EVENTS
        ]
    );
});


test("partial delivery keeps claim and allocation active", async () => {

    const fixture = createFixture();

    const result = await executeDelivery(fixture);

    assert.equal(result.replayed, false);

    assert.equal(
        result.delivery.deliveredQuantity,
        10
    );

    assert.equal(
        result.delivery.claimDeliveredQuantity,
        10
    );

    assert.equal(
        result.delivery.claimStatus,
        "IN_TRANSIT"
    );

    assert.equal(
        result.delivery.allocationStatus,
        "ACTIVE"
    );
});


test("complete delivery closes claim and allocation", async () => {

    const fixture = createFixture();

    fixture.input.quantity = 30;

    const result = await executeDelivery(fixture);

    assert.equal(
        result.delivery.claimStatus,
        "DELIVERED"
    );

    assert.equal(
        result.delivery.allocationStatus,
        "DELIVERED"
    );

    assert.equal(
        result.delivery.requestStatus,
        "OPEN"
    );
});


test("delivery fulfills shelter request when demand is met", async () => {

    const fixture = createFixture();

    fixture.records.request.requiredQuantity = 30;

    fixture.records.request.remainingQuantity = 0;

    fixture.input.quantity = 30;

    const result = await executeDelivery(fixture);

    assert.equal(
        result.delivery.requestStatus,
        "FULFILLED"
    );
});


test("delivery moves stock from transit to delivered", async () => {

    const fixture = createFixture();

    await executeDelivery(fixture);

    const update =
        fixture.commands[0].input.TransactItems[0].Update;

    assert.ok(
        update.UpdateExpression.includes(
            "inTransitQuantity = inTransitQuantity - :q"
        )
    );

    assert.ok(
        update.UpdateExpression.includes(
            "deliveredQuantity = deliveredQuantity + :q"
        )
    );

    assert.equal(
        update.ExpressionAttributeValues[":q"],
        10
    );

    assert.equal(
        update.ExpressionAttributeValues[":expectedVersion"],
        3
    );
});


test("delivery preserves remaining uncommitted demand", async () => {

    const fixture = createFixture();

    await executeDelivery(fixture);

    const update =
        fixture.commands[0].input.TransactItems[1].Update;

    assert.equal(
        update.ExpressionAttributeValues[":remaining"],
        50
    );

    assert.equal(
        update.ExpressionAttributeValues[":maxDeliveredBefore"],
        70
    );
});


test("delivery audit event is conditionally inserted", async () => {

    const fixture = createFixture();

    const result = await executeDelivery(fixture);

    const audit =
        fixture.commands[0].input.TransactItems[4].Put;

    assert.equal(
        audit.ConditionExpression,
        "attribute_not_exists(eventId)"
    );

    assert.equal(
        audit.Item.eventType,
        "DELIVERY_CONFIRMED"
    );

    assert.deepEqual(
        audit.Item.result,
        result.delivery
    );

    assert.equal(
        audit.Item.fingerprint,
        generateDeliveryFingerprint(fixture.input)
    );
});


test("rejects delivery without volunteer identity", async () => {

    const fixture = createFixture();

    fixture.volunteerId = "";

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(401, "UNAUTHENTICATED")
    );

    assert.equal(fixture.calls.writes, 0);
});


test("rejects delivery by another volunteer", async () => {

    const fixture = createFixture();

    fixture.volunteerId = "volunteer-002";

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(403, "CLAIM_ACCESS_DENIED")
    );

    assert.equal(fixture.calls.writes, 0);
});


test("rejects delivery before pickup", async () => {

    const fixture = createFixture();

    fixture.records.claim.status = "RESERVED";

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );
});


test("rejects delivery exceeding remaining claim quantity", async () => {

    const fixture = createFixture();

    fixture.input.quantity = 31;

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "CLAIM_QUANTITY_EXCEEDED")
    );
});


test("rejects allocation belonging to another claim", async () => {

    const fixture = createFixture();

    fixture.records.allocation.claimId = "claim-002";

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(403, "ALLOCATION_ACCESS_DENIED")
    );
});


test("rejects delivery exceeding allocation quantity", async () => {

    const fixture = createFixture();

    fixture.records.allocation.quantity = 5;

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "ALLOCATION_QUANTITY_EXCEEDED")
    );
});


test("rejects overdelivery after shelter demand reduction", async () => {

    const fixture = createFixture();

    fixture.records.request.requiredQuantity = 5;

    fixture.records.request.remainingQuantity = 0;

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "SHELTER_DEMAND_EXCEEDED")
    );

    assert.equal(fixture.calls.writes, 0);
});


test("rejects delivery to cancelled shelter request", async () => {

    const fixture = createFixture();

    fixture.records.request.status = "CANCELLED";

    fixture.records.request.remainingQuantity = 0;

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "REQUEST_NOT_OPEN")
    );

    assert.equal(fixture.calls.writes, 0);
});


test("duplicate delivery returns original result without another write", async () => {

    const fixture = createFixture();

    const first = await executeDelivery(fixture);

    const event =
        fixture.commands[0].input.TransactItems[4].Put.Item;

    fixture.dependencies.getDeliveryEvent =
        async () => event;

    const second = await executeDelivery(fixture);

    assert.equal(second.replayed, true);

    assert.deepEqual(
        second.delivery,
        first.delivery
    );

    assert.equal(fixture.calls.writes, 1);
});


test("rejects reused delivery key with changed payload", async () => {

    const fixture = createFixture();

    await executeDelivery(fixture);

    const event =
        fixture.commands[0].input.TransactItems[4].Put.Item;

    fixture.dependencies.getDeliveryEvent =
        async () => event;

    fixture.input.quantity = 20;

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "IDEMPOTENCY_KEY_REUSED")
    );

    assert.equal(fixture.calls.writes, 1);
});


test("recovers successful delivery after lost response", async () => {

    const fixture = createFixture();

    let savedEvent = null;

    const originalWrite =
        fixture.dependencies.deliverAtomically;

    fixture.dependencies.getDeliveryEvent =
        async () => savedEvent;

    fixture.dependencies.deliverAtomically =
        async (...args) => {

            await originalWrite(...args);

            savedEvent =
                fixture.commands[0].input.TransactItems[4].Put.Item;

            throw new Error("Network response lost");
        };

    const result = await executeDelivery(fixture);

    assert.equal(result.replayed, true);

    assert.equal(fixture.calls.writes, 1);
});


test("retries delivery after transaction conflict", async () => {

    const fixture = createFixture();

    const originalWrite =
        fixture.dependencies.deliverAtomically;

    let attempts = 0;

    fixture.dependencies.deliverAtomically =
        async (...args) => {

            attempts++;

            if (attempts === 1) {
                throw createConflictError();
            }

            return originalWrite(...args);
        };

    const result = await executeDelivery(fixture);

    assert.equal(result.replayed, false);

    assert.equal(attempts, 2);

    assert.equal(fixture.calls.sleeps, 1);
});


test("stops delivery after maximum retry attempts", async () => {

    const fixture = createFixture();

    fixture.dependencies.deliverAtomically =
        async () => {

            fixture.calls.writes++;

            throw createConflictError();
        };

    await assert.rejects(
        executeDelivery(fixture),
        matchesError(409, "DELIVERY_CONFLICT")
    );

    assert.equal(fixture.calls.writes, 3);

    assert.equal(fixture.calls.sleeps, 2);
});


test("delivery uses reallocated shelter destination", async () => {

    const fixture = createFixture();

    fixture.records.allocation.requestId =
        "request-002";

    fixture.records.request.requestId =
        "request-002";

    fixture.dependencies.getRequestById =
        async (requestId) => {

            assert.equal(requestId, "request-002");

            return fixture.records.request;
        };

    const result = await executeDelivery(fixture);

    assert.equal(
        result.delivery.requestId,
        "request-002"
    );
});
