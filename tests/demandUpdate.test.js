
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    demandUpdateSchema
} = require("../backend/schemas/demandUpdate.schema");

const {
    updateDemandAtomically
} = require("../backend/repositories/demandUpdate.repository");

const {
    updateShelterDemand
} = require("../backend/services/demandUpdate.service");

const TABLES = require("../backend/config/tables");


function createFixture() {

    const request = {
        requestId: "request-001",
        shelterId: "shelter-001",
        itemType: "BLANKET",
        sizeCategory: "GENERAL",
        requiredQuantity: 80,
        committedQuantity: 30,
        deliveredQuantity: 0,
        remainingQuantity: 50,
        status: "OPEN",
        version: 2
    };

    const input = {
        requestId: "request-001",
        requiredQuantity: 20,
        expectedVersion: 2
    };

    const actor = {
        userId: "representative-001",
        role: "SHELTER",
        shelterId: "shelter-001"
    };

    const commands = [];

    const client = {
        send: async command => {
            commands.push(command);
            return {};
        }
    };

    const dependencies = {

        getRequestById: async () => request,

        updateDemandAtomically: async (...args) =>
            updateDemandAtomically(...args, client),

        now: () =>
            new Date("2026-12-18T12:45:00.000Z")
    };

    return {
        request,
        input,
        actor,
        commands,
        dependencies
    };
}


function executeUpdate(fixture) {

    return updateShelterDemand(
        fixture.input,
        fixture.actor,
        fixture.dependencies
    );
}


function matchesError(statusCode, code) {

    return error =>
        error.statusCode === statusCode &&
        error.code === code;
}


// 1. Schema validation

test("accepts valid demand update including zero", () => {

    const { input } = createFixture();

    assert.deepEqual(
        demandUpdateSchema.parse(input),
        input
    );

    assert.equal(
        demandUpdateSchema.parse({
            ...input,
            requiredQuantity: 0
        }).requiredQuantity,
        0
    );
});


test("rejects invalid demand quantities", () => {

    const { input } = createFixture();

    for (const quantity of [-1, 1.5, 100001]) {

        assert.throws(() =>
            demandUpdateSchema.parse({
                ...input,
                requiredQuantity: quantity
            })
        );
    }
});


test("rejects client-controlled commitment", () => {

    const { input } = createFixture();

    assert.throws(() =>
        demandUpdateSchema.parse({
            ...input,
            committedQuantity: 0
        })
    );
});


// 2. Demand calculation

test("detects excess after shelter demand reduction", async () => {

    const fixture = createFixture();

    const result = await executeUpdate(fixture);

    assert.equal(result.request.requiredQuantity, 20);
    assert.equal(result.request.committedQuantity, 30);
    assert.equal(result.request.deliveredQuantity, 0);
    assert.equal(result.request.remainingQuantity, 0);
    assert.equal(result.excessCommitment, 10);
    assert.equal(result.reallocationRequired, true);
    assert.equal(result.request.version, 3);
    assert.equal(result.changed, true);
});


test("increasing demand recalculates remaining requirement", async () => {

    const fixture = createFixture();

    fixture.input.requiredQuantity = 100;

    const result = await executeUpdate(fixture);

    assert.equal(result.request.remainingQuantity, 70);
    assert.equal(result.excessCommitment, 0);
    assert.equal(result.reallocationRequired, false);
});


test("accounts for previously delivered resources", async () => {

    const fixture = createFixture();

    fixture.request.deliveredQuantity = 10;
    fixture.request.remainingQuantity = 40;

    const result = await executeUpdate(fixture);

    assert.equal(result.request.deliveredQuantity, 10);
    assert.equal(result.request.committedQuantity, 30);
    assert.equal(result.excessCommitment, 20);
});


test("zero demand preserves existing commitments", async () => {

    const fixture = createFixture();

    fixture.input.requiredQuantity = 0;

    const result = await executeUpdate(fixture);

    assert.equal(result.request.status, "FULFILLED");
    assert.equal(result.request.committedQuantity, 30);
    assert.equal(result.excessCommitment, 30);
});


test("additional demand reopens fulfilled request", async () => {

    const fixture = createFixture();

    Object.assign(fixture.request, {
        requiredQuantity: 30,
        committedQuantity: 0,
        deliveredQuantity: 30,
        remainingQuantity: 0,
        status: "FULFILLED"
    });

    fixture.input.requiredQuantity = 50;

    const result = await executeUpdate(fixture);

    assert.equal(result.request.status, "OPEN");
    assert.equal(result.request.remainingQuantity, 20);
});


// 3. Atomic transaction

test("updates demand and audit without modifying inventory", async () => {

    const fixture = createFixture();

    await executeUpdate(fixture);

    assert.equal(fixture.commands.length, 1);

    const items =
        fixture.commands[0].input.TransactItems;

    assert.equal(items.length, 2);

    assert.equal(
        items[0].Update.TableName,
        TABLES.REQUESTS
    );

    assert.equal(
        items[1].Put.TableName,
        TABLES.AUDIT_EVENTS
    );
});


test("protects demand update with version and delivery conditions", async () => {

    const fixture = createFixture();

    await executeUpdate(fixture);

    const update =
        fixture.commands[0].input.TransactItems[0].Update;

    assert.ok(
        update.ConditionExpression.includes(
            "#version = :expectedVersion"
        )
    );

    assert.ok(
        update.ConditionExpression.includes(
            "deliveredQuantity <= :required"
        )
    );

    assert.ok(
        update.ConditionExpression.includes(
            "#status <> :cancelled"
        )
    );

    assert.equal(
        update.ExpressionAttributeValues[":expectedVersion"],
        2
    );
});


test("creates audit event containing demand change and excess", async () => {

    const fixture = createFixture();

    await executeUpdate(fixture);

    const audit =
        fixture.commands[0].input.TransactItems[1].Put;

    assert.equal(
        audit.ConditionExpression,
        "attribute_not_exists(eventId)"
    );

    assert.equal(
        audit.Item.eventType,
        "SHELTER_DEMAND_UPDATED"
    );

    assert.equal(audit.Item.previousRequiredQuantity, 80);
    assert.equal(audit.Item.newRequiredQuantity, 20);
    assert.equal(audit.Item.excessCommitment, 10);
});


// 4. Authorization and validation

test("rejects unauthenticated demand modification", async () => {

    const fixture = createFixture();

    fixture.actor = null;

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(401, "UNAUTHENTICATED")
    );
});


test("rejects volunteer demand modification", async () => {

    const fixture = createFixture();

    fixture.actor.role = "VOLUNTEER";

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(403, "DEMAND_UPDATE_FORBIDDEN")
    );
});


test("rejects modification of another shelter request", async () => {

    const fixture = createFixture();

    fixture.actor.shelterId = "shelter-002";

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(403, "REQUEST_ACCESS_DENIED")
    );
});


test("allows authorized coordinator to modify demand", async () => {

    const fixture = createFixture();

    fixture.actor = {
        userId: "coordinator-001",
        role: "COORDINATOR"
    };

    const result = await executeUpdate(fixture);

    assert.equal(result.changed, true);
});


test("rejects cancelled request modification", async () => {

    const fixture = createFixture();

    fixture.request.status = "CANCELLED";
    fixture.request.remainingQuantity = 0;

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(409, "REQUEST_CANCELLED")
    );
});


test("rejects requirement below delivered quantity", async () => {

    const fixture = createFixture();

    fixture.request.deliveredQuantity = 25;
    fixture.request.remainingQuantity = 25;

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(409, "REQUIREMENT_BELOW_DELIVERED")
    );

    assert.equal(fixture.commands.length, 0);
});


// 5. Concurrency and no-op handling

test("rejects stale request version", async () => {

    const fixture = createFixture();

    fixture.input.expectedVersion = 1;

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(409, "STALE_REQUEST_VERSION")
    );

    assert.equal(fixture.commands.length, 0);
});


test("avoids unnecessary writes for unchanged demand", async () => {

    const fixture = createFixture();

    fixture.input.requiredQuantity = 80;

    const result = await executeUpdate(fixture);

    assert.equal(result.changed, false);
    assert.equal(result.request.version, 2);
    assert.equal(fixture.commands.length, 0);
});


test("rejects concurrent demand update without automatic retry", async () => {

    const fixture = createFixture();

    let attempts = 0;

    fixture.dependencies.updateDemandAtomically =
        async () => {

            attempts++;

            const error = new Error("Version conflict");

            error.name = "TransactionCanceledException";

            error.CancellationReasons = [
                { Code: "ConditionalCheckFailed" },
                { Code: "None" }
            ];

            throw error;
        };

    await assert.rejects(
        executeUpdate(fixture),
        matchesError(409, "DEMAND_UPDATE_CONFLICT")
    );

    assert.equal(attempts, 1);
});
