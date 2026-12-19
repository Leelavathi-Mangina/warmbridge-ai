const test = require("node:test");
const assert = require("node:assert/strict");

const {
  pickupClaim,
} = require("../backend/services/claimLifecycle.service");

const {
  CLAIM_STATUS,
} = require("../backend/constants/claim");


// Fixed time for deterministic testing
const NOW = new Date("2026-12-19T10:00:00.000Z");


// Original reserved claim
function createClaim(overrides = {}) {
  return {
    claimId: "claim-1",
    volunteerId: "volunteer-1",
    bundleId: "bundle-1",
    requestId: "request-1",
    quantity: 30,
    deliveredQuantity: 0,
    status: CLAIM_STATUS.RESERVED,
    version: 1,
    expiresAt: "2026-12-19T10:30:00.000Z",
    ...overrides,
  };
}


// Inventory after another pickup succeeds
function createInventory(overrides = {}) {
  return {
    bundleId: "bundle-1",
    totalQuantity: 100,
    availableQuantity: 70,
    reservedQuantity: 0,
    inTransitQuantity: 30,
    deliveredQuantity: 0,
    version: 3,
    ...overrides,
  };
}


// Mock dependencies
function createDependencies(
  claimSnapshots,
  inventorySnapshots = [createInventory()]
) {
  let claimReads = 0;
  let inventoryReads = 0;
  let transactionCalls = 0;
  let sleepCalls = 0;

  return {
    getClaimById: async () => {
      const index = Math.min(
        claimReads++,
        claimSnapshots.length - 1
      );

      return claimSnapshots[index];
    },

    getInventoryById: async () => {
      const index = Math.min(
        inventoryReads++,
        inventorySnapshots.length - 1
      );

      return inventorySnapshots[index];
    },

    pickupClaimAtomically: async (claim) => {
      transactionCalls++;

      return {
        ...claim,
        status: CLAIM_STATUS.IN_TRANSIT,
        version: claim.version + 1,
      };
    },

    now: () => new Date(NOW),

    sleep: async () => {
      sleepCalls++;
    },

    getCounts: () => ({
      claimReads,
      inventoryReads,
      transactionCalls,
      sleepCalls,
    }),
  };
}


// Test 1: Concurrent pickup already succeeded
test("stale pickup returns existing IN_TRANSIT claim", async () => {
  const original = createClaim();

  const latest = createClaim({
    status: CLAIM_STATUS.IN_TRANSIT,
    version: 2,
  });

  const dependencies = createDependencies([
    original,
    latest,
  ]);

  const result = await pickupClaim(
    "claim-1",
    "volunteer-1",
    dependencies
  );

  assert.equal(result.replayed, true);
  assert.deepEqual(result.claim, latest);
  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );
});


// Test 2: Claim already delivered
test("stale pickup returns existing DELIVERED claim", async () => {
  const latest = createClaim({
    status: CLAIM_STATUS.DELIVERED,
    deliveredQuantity: 30,
    version: 3,
  });

  const dependencies = createDependencies(
    [createClaim(), latest],
    [
      createInventory({
        inTransitQuantity: 0,
        deliveredQuantity: 30,
      }),
    ]
  );

  const result = await pickupClaim(
    "claim-1",
    "volunteer-1",
    dependencies
  );

  assert.equal(result.replayed, true);
  assert.deepEqual(result.claim, latest);
  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );
});


// Test 3: Concurrent cancellation wins
test("stale pickup rejects concurrently cancelled claim", async () => {
  const dependencies = createDependencies(
    [
      createClaim(),
      createClaim({
        status: CLAIM_STATUS.CANCELLED,
        version: 2,
      }),
    ],
    [
      createInventory({
        availableQuantity: 100,
        inTransitQuantity: 0,
      }),
    ]
  );

  await assert.rejects(
    () =>
      pickupClaim(
        "claim-1",
        "volunteer-1",
        dependencies
      ),
    (error) =>
      error.statusCode === 409 &&
      error.code === "INVALID_CLAIM_STATUS"
  );

  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );
});


// Test 4: Concurrent expiry wins
test("stale pickup rejects concurrently expired claim", async () => {
  const dependencies = createDependencies(
    [
      createClaim(),
      createClaim({
        status: CLAIM_STATUS.EXPIRED,
        version: 2,
      }),
    ],
    [
      createInventory({
        availableQuantity: 100,
        inTransitQuantity: 0,
      }),
    ]
  );

  await assert.rejects(
    () =>
      pickupClaim(
        "claim-1",
        "volunteer-1",
        dependencies
      ),
    (error) =>
      error.statusCode === 409 &&
      error.code === "INVALID_CLAIM_STATUS"
  );

  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );
});


// Test 5: Genuine inventory inconsistency
test("unchanged reserved claim still reports genuine stock inconsistency", async () => {
  const claim = createClaim();

  const dependencies = createDependencies([
    claim,
    claim,
  ]);

  await assert.rejects(
    () =>
      pickupClaim(
        "claim-1",
        "volunteer-1",
        dependencies
      ),
    (error) =>
      error.statusCode === 500 &&
      error.code === "RESERVED_STOCK_INCONSISTENT"
  );

  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );

  assert.equal(
    dependencies.getCounts().sleepCalls,
    0
  );
});


// Test 6: Changed claim version triggers retry
test("stale reserved claim retries with fresh records", async () => {
  const original = createClaim();

  const latest = createClaim({
    version: 2,
  });

  const dependencies = createDependencies(
    [original, latest, latest],
    [
      createInventory(),
      createInventory({
        reservedQuantity: 30,
        inTransitQuantity: 0,
        version: 4,
      }),
    ]
  );

  const result = await pickupClaim(
    "claim-1",
    "volunteer-1",
    dependencies
  );

  assert.equal(result.replayed, false);

  assert.equal(
    result.claim.status,
    CLAIM_STATUS.IN_TRANSIT
  );

  assert.equal(result.claim.version, 3);

  assert.equal(
    dependencies.getCounts().sleepCalls,
    1
  );

  assert.equal(
    dependencies.getCounts().transactionCalls,
    1
  );
});


// Test 7: Retry limit is enforced
test("stale pickup stops after maximum attempts", async () => {
  const dependencies = createDependencies([
    createClaim({ version: 1 }),
    createClaim({ version: 2 }),
    createClaim({ version: 2 }),
    createClaim({ version: 3 }),
    createClaim({ version: 3 }),
    createClaim({ version: 4 }),
  ]);

  await assert.rejects(
    () =>
      pickupClaim(
        "claim-1",
        "volunteer-1",
        dependencies
      ),
    (error) =>
      error.statusCode === 409 &&
      error.code === "PICKUP_CONFLICT"
  );

  assert.equal(
    dependencies.getCounts().sleepCalls,
    2
  );

  assert.equal(
    dependencies.getCounts().transactionCalls,
    0
  );
});
