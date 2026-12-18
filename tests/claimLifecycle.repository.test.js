
const test = require("node:test");
const assert = require("node:assert/strict");

const TABLES = require("../backend/config/tables");

const {
    pickupClaimAtomically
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
