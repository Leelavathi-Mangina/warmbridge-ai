
const test = require("node:test");
const assert = require("node:assert/strict");

const TABLES = require("../backend/config/tables");

const {
    pickupClaimAtomically,
    getAllocationById,
    releaseClaimAtomically
} = require("../backend/repositories/claimLifecycle.repository");


function createFixture() {

    const claim = {
        claimId: "claim-001",
        volunteerId: "volunteer-001",
        bundleId: "bundle-001",
        requestId: "request-001",
        quantity: 30,
        deliveredQuantity: 0,
        status: "RESERVED",
        version: 1,
        expiresAt: "2026-12-18T10:30:00.000Z"
    };

    const inventory = {
        bundleId: "bundle-001",
        totalQuantity: 100,
        availableQuantity: 70,
        reservedQuantity: 30,
        inTransitQuantity: 0,
        deliveredQuantity: 0,
        version: 2
    };

    const currentTime = new Date(
        "2026-12-18T10:15:00.000Z"
    );

    const commands = [];

    const client = {
        send: async (command) => {
            commands.push(command);
            return {};
        }
    };

    return {
        claim,
        inventory,
        currentTime,
        commands,
        client
    };
}


async function executePickup() {

    const fixture = createFixture();

    const result = await pickupClaimAtomically(
        fixture.claim,
        fixture.inventory,
        fixture.currentTime,
        fixture.client
    );

    return {
        ...fixture,
        result,
        items: fixture.commands[0].input.TransactItems
    };
}


// TEST 1
test("pickup creates one transaction with three operations", async () => {

    const { commands, items } = await executePickup();

    assert.equal(commands.length, 1);
    assert.equal(items.length, 3);

    assert.equal(
        commands[0].constructor.name,
        "TransactWriteCommand"
    );
});


// TEST 2
test("pickup moves reserved stock into transit", async () => {

    const { items } = await executePickup();

    const update = items[0].Update;

    assert.equal(
        update.TableName,
        TABLES.INVENTORY
    );

    assert.match(
        update.UpdateExpression,
        /reservedQuantity = reservedQuantity - :q/
    );

    assert.match(
        update.UpdateExpression,
        /inTransitQuantity = inTransitQuantity \+ :q/
    );

    assert.equal(
        update.ExpressionAttributeValues[":q"],
        30
    );
});


// TEST 3
test("pickup protects stock and inventory version", async () => {

    const { items } = await executePickup();

    const update = items[0].Update;

    assert.match(
        update.ConditionExpression,
        /reservedQuantity >= :q/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );

    assert.equal(
        update.ExpressionAttributeValues[":expectedVersion"],
        2
    );
});


// TEST 4
test("pickup changes claim status to IN_TRANSIT", async () => {

    const { items } = await executePickup();

    const update = items[1].Update;

    assert.equal(update.TableName, TABLES.CLAIMS);

    assert.equal(
        update.ExpressionAttributeValues[":inTransit"],
        "IN_TRANSIT"
    );

    assert.match(
        update.UpdateExpression,
        /#status = :inTransit/
    );
});


// TEST 5
test("pickup protects claim status, ownership, version and expiry", async () => {

    const { items } = await executePickup();

    const update = items[1].Update;

    assert.match(
        update.ConditionExpression,
        /#status = :reserved/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );

    assert.match(
        update.ConditionExpression,
        /volunteerId = :volunteerId/
    );

    assert.match(
        update.ConditionExpression,
        /expiresAt > :now/
    );

    assert.equal(
        update.ExpressionAttributeValues[":reserved"],
        "RESERVED"
    );

    assert.equal(
        update.ExpressionAttributeValues[":volunteerId"],
        "volunteer-001"
    );

    assert.equal(
        update.ExpressionAttributeValues[":expectedVersion"],
        1
    );
});


// TEST 6
test("pickup creates a deterministic audit event", async () => {

    const { items } = await executePickup();

    const put = items[2].Put;

    assert.equal(
        put.TableName,
        TABLES.AUDIT_EVENTS
    );

    assert.equal(
        put.Item.eventId,
        "claim-001#PICKED_UP"
    );

    assert.equal(
        put.Item.eventType,
        "CLAIM_PICKED_UP"
    );

    assert.equal(put.Item.quantity, 30);

    assert.equal(
        put.Item.previousStatus,
        "RESERVED"
    );

    assert.equal(
        put.Item.newStatus,
        "IN_TRANSIT"
    );

    assert.equal(
        put.ConditionExpression,
        "attribute_not_exists(eventId)"
    );
});


// TEST 7
test("pickup returns updated claim without mutating original claim", async () => {

    const {
        result,
        claim,
        currentTime
    } = await executePickup();

    assert.equal(result.status, "IN_TRANSIT");
    assert.equal(result.version, 2);

    assert.equal(
        result.pickedUpAt,
        currentTime.toISOString()
    );

    assert.equal(claim.status, "RESERVED");
    assert.equal(claim.version, 1);
});


// TEST 8
test("pickup propagates database transaction failure", async () => {

    const {
        claim,
        inventory,
        currentTime
    } = createFixture();

    const error = new Error(
        "Transaction cancelled"
    );

    error.name = "TransactionCanceledException";

    const client = {
        send: async () => {
            throw error;
        }
    };

    await assert.rejects(
        () => pickupClaimAtomically(
            claim,
            inventory,
            currentTime,
            client
        ),
        (actualError) => actualError === error
    );
});



function createReleaseFixture() {

    const fixture = createFixture();

    const request = {
        requestId: "request-001",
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

    return {
        ...fixture,
        request,
        allocation
    };
}


async function executeRelease(
    fixture,
    targetStatus = "CANCELLED"
) {

    const result = await releaseClaimAtomically(
        fixture.claim,
        fixture.inventory,
        fixture.request,
        fixture.allocation,
        targetStatus,
        targetStatus === "EXPIRED"
            ? "SYSTEM"
            : fixture.claim.volunteerId,
        fixture.currentTime,
        fixture.client
    );

    return {
        result,
        items: fixture.commands[0].input.TransactItems
    };
}


// TEST 1
test("release creates one transaction with five operations", async () => {

    const fixture = createReleaseFixture();

    const { items } = await executeRelease(fixture);

    assert.equal(fixture.commands.length, 1);
    assert.equal(items.length, 5);

    assert.deepEqual(
        items.map(item =>
            (item.Update ?? item.Put).TableName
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


// TEST 2
test("release restores available stock and protects inventory version", async () => {

    const { items } = await executeRelease(
        createReleaseFixture()
    );

    const update = items[0].Update;

    assert.match(
        update.UpdateExpression,
        /availableQuantity = availableQuantity \+ :q/
    );

    assert.match(
        update.UpdateExpression,
        /reservedQuantity = reservedQuantity - :q/
    );

    assert.match(
        update.ConditionExpression,
        /reservedQuantity >= :q/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );

    assert.equal(
        update.ExpressionAttributeValues[":q"],
        30
    );
});


// TEST 3
test("release restores normal remaining shelter demand", async () => {

    const { items } = await executeRelease(
        createReleaseFixture()
    );

    const update = items[1].Update;

    assert.equal(
        update.ExpressionAttributeValues[":remaining"],
        80
    );

    assert.match(
        update.UpdateExpression,
        /committedQuantity = committedQuantity - :q/
    );

    assert.match(
        update.ConditionExpression,
        /committedQuantity >= :q/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );
});


// TEST 4
test("release recalculates demand after requirement reduction", async () => {

    const fixture = createReleaseFixture();

    fixture.request.requiredQuantity = 20;
    fixture.request.remainingQuantity = 0;

    const { items } = await executeRelease(fixture);

    assert.equal(
        items[1].Update
            .ExpressionAttributeValues[":remaining"],
        20
    );
});


// TEST 5
test("release keeps cancelled shelter demand at zero", async () => {

    const fixture = createReleaseFixture();

    fixture.request.status = "CANCELLED";
    fixture.request.remainingQuantity = 0;

    const { items } = await executeRelease(fixture);

    assert.equal(
        items[1].Update
            .ExpressionAttributeValues[":remaining"],
        0
    );
});


// TEST 6
test("cancellation protects claim state, ownership and version", async () => {

    const { result, items } = await executeRelease(
        createReleaseFixture()
    );

    const update = items[2].Update;

    assert.equal(result.status, "CANCELLED");
    assert.equal(result.version, 2);

    assert.match(
        update.ConditionExpression,
        /#status = :reserved/
    );

    assert.match(
        update.ConditionExpression,
        /volunteerId = :volunteerId/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );

    assert.doesNotMatch(
        update.ConditionExpression,
        /expiresAt <= :now/
    );
});


// TEST 7
test("expiry transaction requires reservation deadline to pass", async () => {

    const fixture = createReleaseFixture();

    fixture.currentTime = new Date(
        "2026-12-18T10:31:00.000Z"
    );

    const { result, items } = await executeRelease(
        fixture,
        "EXPIRED"
    );

    assert.equal(result.status, "EXPIRED");

    assert.match(
        items[2].Update.ConditionExpression,
        /expiresAt <= :now/
    );

    assert.equal(
        items[4].Put.Item.performedBy,
        "SYSTEM"
    );
});


// TEST 8
test("release cancels only the matching undelivered allocation", async () => {

    const { items } = await executeRelease(
        createReleaseFixture()
    );

    const update = items[3].Update;

    assert.equal(
        update.ExpressionAttributeValues[":cancelled"],
        "CANCELLED"
    );

    assert.match(
        update.ConditionExpression,
        /#status = :active/
    );

    assert.match(
        update.ConditionExpression,
        /claimId = :claimId/
    );

    assert.match(
        update.ConditionExpression,
        /requestId = :requestId/
    );

    assert.match(
        update.ConditionExpression,
        /quantity = :q/
    );

    assert.match(
        update.ConditionExpression,
        /deliveredQuantity = :zero/
    );

    assert.match(
        update.ConditionExpression,
        /#version = :expectedVersion/
    );
});


// TEST 9
test("release creates deterministic cancellation audit event", async () => {

    const { items } = await executeRelease(
        createReleaseFixture()
    );

    const put = items[4].Put;

    assert.equal(
        put.Item.eventId,
        "claim-001#CANCELLED"
    );

    assert.equal(
        put.Item.eventType,
        "CLAIM_CANCELLED"
    );

    assert.equal(
        put.Item.performedBy,
        "volunteer-001"
    );

    assert.equal(
        put.ConditionExpression,
        "attribute_not_exists(eventId)"
    );
});


// TEST 10
test("allocation retrieval uses strongly consistent read", async () => {

    const fixture = createReleaseFixture();

    fixture.client.send = async (command) => {

        fixture.commands.push(command);

        return {
            Item: fixture.allocation
        };
    };

    const result = await getAllocationById(
        "claim-001#1",
        fixture.client
    );

    const input = fixture.commands[0].input;

    assert.equal(
        input.TableName,
        TABLES.CLAIM_ALLOCATIONS
    );

    assert.equal(input.ConsistentRead, true);

    assert.deepEqual(
        input.Key,
        { allocationId: "claim-001#1" }
    );

    assert.deepEqual(result, fixture.allocation);
});
