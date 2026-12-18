
const test = require("node:test");
const assert = require("node:assert/strict");

const {
    pickupClaim,
    cancelClaim,
    expireClaim
} = require("../backend/services/claimLifecycle.service");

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

    const calls = {
        claimReads: 0,
        inventoryReads: 0,
        writes: 0,
        sleeps: 0
    };

    const dependencies = {

        getClaimById: async () => {
            calls.claimReads++;
            return claim;
        },

        getInventoryById: async () => {
            calls.inventoryReads++;
            return inventory;
        },

        pickupClaimAtomically: async (currentClaim) => {

            calls.writes++;

            return {
                ...currentClaim,
                status: "IN_TRANSIT",
                version: currentClaim.version + 1,
                pickedUpAt: currentTime.toISOString()
            };
        },

        now: () => currentTime,

        sleep: async () => {
            calls.sleeps++;
        }
    };

    return {
        claim,
        inventory,
        currentTime,
        calls,
        dependencies
    };
}


function createConflictError() {

    const error = new Error(
        "Transaction conflict"
    );

    error.name = "TransactionCanceledException";

    error.CancellationReasons = [
        { Code: "ConditionalCheckFailed" },
        { Code: "None" },
        { Code: "None" }
    ];

    return error;
}


function matchesError(statusCode, code) {

    return (error) =>
        error.statusCode === statusCode &&
        error.code === code;
}


// TEST 1
test("successfully confirms pickup", async () => {

    const { dependencies, calls } = createFixture();

    const result = await pickupClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, false);
    assert.equal(result.claim.status, "IN_TRANSIT");
    assert.equal(result.claim.version, 2);
    assert.equal(calls.writes, 1);
});


// TEST 2
test("rejects invalid claim ID", async () => {

    const { dependencies, calls } = createFixture();

    await assert.rejects(
        () => pickupClaim(
            "",
            "volunteer-001",
            dependencies
        ),
        matchesError(400, "INVALID_CLAIM_ID")
    );

    assert.equal(calls.claimReads, 0);
});


// TEST 3
test("rejects missing volunteer identity", async () => {

    const { dependencies } = createFixture();

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "",
            dependencies
        ),
        matchesError(401, "UNAUTHENTICATED")
    );
});


// TEST 4
test("rejects missing claim", async () => {

    const { dependencies, calls } = createFixture();

    dependencies.getClaimById = async () => null;

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(404, "CLAIM_NOT_FOUND")
    );

    assert.equal(calls.writes, 0);
});


// TEST 5
test("rejects pickup by a different volunteer", async () => {

    const { dependencies, calls } = createFixture();

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-002",
            dependencies
        ),
        matchesError(403, "CLAIM_ACCESS_DENIED")
    );

    assert.equal(calls.writes, 0);
});


// TEST 6
test("duplicate pickup returns existing IN_TRANSIT claim", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    claim.status = "IN_TRANSIT";

    const result = await pickupClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.deepEqual(result.claim, claim);
    assert.equal(calls.writes, 0);
    assert.equal(calls.inventoryReads, 0);
});


// TEST 7
test("pickup replay returns already delivered claim", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    claim.status = "DELIVERED";
    claim.deliveredQuantity = 30;

    const result = await pickupClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.equal(result.claim.status, "DELIVERED");
    assert.equal(calls.writes, 0);
});


// TEST 8
test("rejects pickup of cancelled claim", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    claim.status = "CANCELLED";

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 0);
});


// TEST 9
test("rejects pickup of expired claim", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    claim.status = "EXPIRED";

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 0);
});


// TEST 10
test("rejects pickup after reservation deadline", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    claim.expiresAt = "2026-12-18T10:00:00.000Z";

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "RESERVATION_EXPIRED")
    );

    assert.equal(calls.writes, 0);
});


// TEST 11
test("rejects pickup exactly at reservation deadline", async () => {

    const {
        claim,
        currentTime,
        dependencies
    } = createFixture();

    claim.expiresAt = currentTime.toISOString();

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "RESERVATION_EXPIRED")
    );
});


// TEST 12
test("rejects invalid claim expiry timestamp", async () => {

    const { claim, dependencies } = createFixture();

    claim.expiresAt = "invalid-date";

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "CLAIM_INCONSISTENT")
    );
});


// TEST 13
test("rejects inconsistent claim quantity", async () => {

    const { claim, dependencies } = createFixture();

    claim.quantity = -30;

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "CLAIM_INCONSISTENT")
    );
});


// TEST 14
test("rejects missing inventory bundle", async () => {

    const { dependencies } = createFixture();

    dependencies.getInventoryById = async () => null;

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(404, "INVENTORY_NOT_FOUND")
    );
});


// TEST 15
test("rejects inconsistent inventory quantities", async () => {

    const {
        inventory,
        dependencies,
        calls
    } = createFixture();

    inventory.availableQuantity = 90;

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "INVENTORY_INCONSISTENT")
    );

    assert.equal(calls.writes, 0);
});


// TEST 16
test("rejects insufficient reserved stock", async () => {

    const {
        inventory,
        dependencies,
        calls
    } = createFixture();

    inventory.availableQuantity = 90;
    inventory.reservedQuantity = 10;

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(
            500,
            "RESERVED_STOCK_INCONSISTENT"
        )
    );

    assert.equal(calls.writes, 0);
});


// TEST 17
test("rechecks expiry immediately before transaction", async () => {

    const {
        dependencies,
        currentTime,
        calls
    } = createFixture();

    let timeReads = 0;

    dependencies.now = () => {

        timeReads++;

        return timeReads === 1
            ? currentTime
            : new Date(
                "2026-12-18T10:31:00.000Z"
            );
    };

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "RESERVATION_EXPIRED")
    );

    assert.equal(calls.writes, 0);
});


// TEST 18
test("retries pickup conflict using fresh inventory version", async () => {

    const {
        dependencies,
        inventory,
        calls
    } = createFixture();

    const versions = [];

    dependencies.pickupClaimAtomically =
        async (currentClaim, currentInventory) => {

            calls.writes++;

            versions.push(currentInventory.version);

            if (calls.writes === 1) {

                inventory.version = 3;

                throw createConflictError();
            }

            return {
                ...currentClaim,
                status: "IN_TRANSIT",
                version: 2
            };
        };

    const result = await pickupClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, false);
    assert.equal(result.claim.status, "IN_TRANSIT");

    assert.deepEqual(versions, [2, 3]);

    assert.equal(calls.writes, 2);
    assert.equal(calls.inventoryReads, 2);
    assert.equal(calls.sleeps, 1);
});


// TEST 19
test("recovers successful pickup after lost response", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    dependencies.pickupClaimAtomically = async () => {

        calls.writes++;

        claim.status = "IN_TRANSIT";
        claim.version = 2;

        throw new Error("Response lost");
    };

    const result = await pickupClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.equal(result.claim.status, "IN_TRANSIT");
    assert.equal(calls.writes, 1);
});


// TEST 20
test("rejects pickup when expiry wins concurrent transition", async () => {

    const {
        claim,
        dependencies,
        calls
    } = createFixture();

    dependencies.pickupClaimAtomically = async () => {

        calls.writes++;

        claim.status = "EXPIRED";
        claim.version = 2;

        throw createConflictError();
    };

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 1);
    assert.equal(calls.sleeps, 0);
});


// TEST 21
test("stops pickup after maximum retry attempts", async () => {

    const { dependencies, calls } = createFixture();

    dependencies.pickupClaimAtomically = async () => {

        calls.writes++;

        throw createConflictError();
    };

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "PICKUP_CONFLICT")
    );

    assert.equal(calls.writes, 3);
    assert.equal(calls.sleeps, 2);
});


// TEST 22
test("does not retry unexpected database errors", async () => {

    const { dependencies, calls } = createFixture();

    const error = new Error("Access denied");

    error.name = "AccessDeniedException";

    dependencies.pickupClaimAtomically = async () => {

        calls.writes++;

        throw error;
    };

    await assert.rejects(
        () => pickupClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        (actualError) => actualError === error
    );

    assert.equal(calls.writes, 1);
    assert.equal(calls.sleeps, 0);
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

    const releaseArguments = [];

    fixture.dependencies.getRequestById =
        async () => request;

    fixture.dependencies.getAllocationById =
        async () => allocation;

    fixture.dependencies.releaseClaimAtomically =
        async (
            claim,
            inventory,
            currentRequest,
            currentAllocation,
            targetStatus,
            performedBy,
            currentTime
        ) => {

            fixture.calls.writes++;

            releaseArguments.push({
                claim,
                inventory,
                request: currentRequest,
                allocation: currentAllocation,
                targetStatus,
                performedBy,
                currentTime
            });

            return {
                ...claim,
                status: targetStatus,
                version: claim.version + 1,
                releasedAt: currentTime.toISOString()
            };
        };

    return {
        ...fixture,
        request,
        allocation,
        releaseArguments
    };
}


// TEST 1
test("successfully cancels reserved claim", async () => {

    const {
        dependencies,
        calls,
        releaseArguments
    } = createReleaseFixture();

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, false);
    assert.equal(result.claim.status, "CANCELLED");
    assert.equal(calls.writes, 1);

    assert.equal(
        releaseArguments[0].performedBy,
        "volunteer-001"
    );
});


// TEST 2
test("rejects cancellation without volunteer identity", async () => {

    const { dependencies, calls } =
        createReleaseFixture();

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "",
            dependencies
        ),
        matchesError(401, "UNAUTHENTICATED")
    );

    assert.equal(calls.writes, 0);
});


// TEST 3
test("rejects cancellation by a different volunteer", async () => {

    const { dependencies, calls } =
        createReleaseFixture();

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-002",
            dependencies
        ),
        matchesError(403, "CLAIM_ACCESS_DENIED")
    );

    assert.equal(calls.writes, 0);
});


// TEST 4
test("duplicate cancellation does not release stock again", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    claim.status = "CANCELLED";

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.equal(calls.writes, 0);
});


// TEST 5
test("rejects cancellation of in-transit claim", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    claim.status = "IN_TRANSIT";

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 0);
});


// TEST 6
test("rejects expiry before reservation deadline", async () => {

    const { dependencies, calls } =
        createReleaseFixture();

    await assert.rejects(
        () => expireClaim(
            "claim-001",
            dependencies
        ),
        matchesError(
            409,
            "RESERVATION_NOT_EXPIRED"
        )
    );

    assert.equal(calls.writes, 0);
});


// TEST 7
test("successfully expires reservation exactly at deadline", async () => {

    const {
        claim,
        dependencies,
        calls,
        releaseArguments
    } = createReleaseFixture();

    dependencies.now = () =>
        new Date(claim.expiresAt);

    const result = await expireClaim(
        "claim-001",
        dependencies
    );

    assert.equal(result.claim.status, "EXPIRED");
    assert.equal(result.replayed, false);
    assert.equal(calls.writes, 1);

    assert.equal(
        releaseArguments[0].performedBy,
        "SYSTEM"
    );
});


// TEST 8
test("duplicate expiry does not release stock again", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    claim.status = "EXPIRED";

    const result = await expireClaim(
        "claim-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.equal(calls.writes, 0);
});


// TEST 9
test("never expires physically collected inventory", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    claim.status = "IN_TRANSIT";

    dependencies.now = () =>
        new Date("2026-12-18T11:00:00.000Z");

    await assert.rejects(
        () => expireClaim(
            "claim-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 0);
});


// TEST 10
test("rejects release when reserved inventory is insufficient", async () => {

    const { inventory, dependencies, calls } =
        createReleaseFixture();

    inventory.availableQuantity = 90;
    inventory.reservedQuantity = 10;

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "INVENTORY_INCONSISTENT")
    );

    assert.equal(calls.writes, 0);
});


// TEST 11
test("rejects release when shelter commitment is insufficient", async () => {

    const { request, dependencies, calls } =
        createReleaseFixture();

    request.committedQuantity = 10;
    request.remainingQuantity = 70;

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "REQUEST_INCONSISTENT")
    );

    assert.equal(calls.writes, 0);
});


// TEST 12
test("rejects release with mismatched allocation", async () => {

    const { allocation, dependencies, calls } =
        createReleaseFixture();

    allocation.quantity = 20;

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(500, "ALLOCATION_INCONSISTENT")
    );

    assert.equal(calls.writes, 0);
});


// TEST 13
test("allows release after shelter requirement reduction", async () => {

    const { request, dependencies, calls } =
        createReleaseFixture();

    request.requiredQuantity = 20;
    request.remainingQuantity = 0;

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.claim.status, "CANCELLED");
    assert.equal(calls.writes, 1);
});


// TEST 14
test("allows release from cancelled shelter request", async () => {

    const { request, dependencies, calls } =
        createReleaseFixture();

    request.status = "CANCELLED";
    request.remainingQuantity = 0;

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.claim.status, "CANCELLED");
    assert.equal(calls.writes, 1);
});


// TEST 15
test("rejects expiry when concurrent pickup wins", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    dependencies.now = () =>
        new Date(claim.expiresAt);

    dependencies.releaseClaimAtomically =
        async () => {

            calls.writes++;

            claim.status = "IN_TRANSIT";
            claim.version = 2;

            throw createConflictError();
        };

    await assert.rejects(
        () => expireClaim(
            "claim-001",
            dependencies
        ),
        matchesError(409, "INVALID_CLAIM_STATUS")
    );

    assert.equal(calls.writes, 1);
    assert.equal(calls.sleeps, 0);
});


// TEST 16
test("recovers successful cancellation after lost response", async () => {

    const { claim, dependencies, calls } =
        createReleaseFixture();

    dependencies.releaseClaimAtomically =
        async () => {

            calls.writes++;

            claim.status = "CANCELLED";
            claim.version = 2;

            throw new Error("Response lost");
        };

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, true);
    assert.equal(result.claim.status, "CANCELLED");
    assert.equal(calls.writes, 1);
});


// TEST 17
test("retries release using latest shelter demand version", async () => {

    const {
        request,
        dependencies,
        calls
    } = createReleaseFixture();

    const versions = [];

    dependencies.releaseClaimAtomically =
        async (claim, inventory, currentRequest) => {

            calls.writes++;

            versions.push(currentRequest.version);

            if (calls.writes === 1) {

                request.requiredQuantity = 20;
                request.remainingQuantity = 0;
                request.version = 3;

                throw createConflictError();
            }

            assert.equal(
                currentRequest.requiredQuantity,
                20
            );

            return {
                ...claim,
                status: "CANCELLED",
                version: 2
            };
        };

    const result = await cancelClaim(
        "claim-001",
        "volunteer-001",
        dependencies
    );

    assert.equal(result.replayed, false);
    assert.deepEqual(versions, [2, 3]);
    assert.equal(calls.writes, 2);
    assert.equal(calls.sleeps, 1);
});


// TEST 18
test("stops release after maximum retry attempts", async () => {

    const { dependencies, calls } =
        createReleaseFixture();

    dependencies.releaseClaimAtomically =
        async () => {

            calls.writes++;

            throw createConflictError();
        };

    await assert.rejects(
        () => cancelClaim(
            "claim-001",
            "volunteer-001",
            dependencies
        ),
        matchesError(409, "RELEASE_CONFLICT")
    );

    assert.equal(calls.writes, 3);
    assert.equal(calls.sleeps, 2);
});
