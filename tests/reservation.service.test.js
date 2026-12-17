
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  reserveClaim
} = require("../backend/services/reservation.service");

const {
  createReservationRecords
} = require("../backend/services/claim.service");

const input = {
  bundleId: "BUNDLE-001",
  requestId: "REQUEST-001",
  quantity: 30
};

const volunteerId = "VOL-001";
const key = "reservation-key-001";

const inventory = {
  bundleId: "BUNDLE-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  totalQuantity: 100,
  availableQuantity: 100,
  reservedQuantity: 0,
  inTransitQuantity: 0,
  deliveredQuantity: 0,
  version: 1
};

const request = {
  requestId: "REQUEST-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  requiredQuantity: 80,
  committedQuantity: 0,
  deliveredQuantity: 0,
  remainingQuantity: 80,
  status: "OPEN",
  version: 1
};

function makeDependencies(overrides = {}) {
  return {
    getClaimById: async () => null,

    getInventoryById: async () => ({
      ...inventory
    }),

    getRequestById: async () => ({
      ...request
    }),

    reserveClaimAtomically: async records =>
      records.claim,

    sleep: async () => {},

    ...overrides
  };
}

function makeConflict() {
  const error = new Error("Transaction conflict");

  error.name = "TransactionCanceledException";

  error.CancellationReasons = [
    { Code: "ConditionalCheckFailed" }
  ];

  return error;
}

test("successfully orchestrates a reservation", async () => {
  const result = await reserveClaim(
    input,
    volunteerId,
    key,
    makeDependencies()
  );

  assert.equal(result.claim.quantity, 30);
  assert.equal(result.claim.status, "RESERVED");
  assert.equal(result.replayed, false);
});

test("returns existing claim for duplicate request", async () => {
  const { claim } = createReservationRecords(
    input,
    volunteerId,
    key
  );

  let writes = 0;

  const dependencies = makeDependencies({
    getClaimById: async () => claim,

    reserveClaimAtomically: async () => {
      writes++;
    }
  });

  const result = await reserveClaim(
    input,
    volunteerId,
    key,
    dependencies
  );

  assert.equal(result.replayed, true);
  assert.deepEqual(result.claim, claim);
  assert.equal(writes, 0);
});

test("rejects same key with changed quantity", async () => {
  const { claim } = createReservationRecords(
    input,
    volunteerId,
    key
  );

  await assert.rejects(
    () => reserveClaim(
      { ...input, quantity: 50 },
      volunteerId,
      key,
      makeDependencies({
        getClaimById: async () => claim
      })
    ),
    { code: "IDEMPOTENCY_KEY_REUSED" }
  );
});

test("rejects missing inventory", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getInventoryById: async () => null
      })
    ),
    { code: "INVENTORY_NOT_FOUND" }
  );
});

test("rejects missing shelter request", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getRequestById: async () => null
      })
    ),
    { code: "REQUEST_NOT_FOUND" }
  );
});

test("rejects insufficient inventory", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getInventoryById: async () => ({
          ...inventory,
          availableQuantity: 20,
          reservedQuantity: 80
        })
      })
    ),
    { code: "INSUFFICIENT_STOCK" }
  );
});

test("rejects insufficient shelter demand", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getRequestById: async () => ({
          ...request,
          committedQuantity: 60,
          remainingQuantity: 20
        })
      })
    ),
    { code: "INSUFFICIENT_DEMAND" }
  );
});

test("rejects incompatible item types", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getInventoryById: async () => ({
          ...inventory,
          itemType: "JACKET"
        })
      })
    ),
    { code: "ITEM_TYPE_MISMATCH" }
  );
});

test("rejects incompatible sizes", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getInventoryById: async () => ({
          ...inventory,
          sizeCategory: "CHILD"
        })
      })
    ),
    { code: "SIZE_MISMATCH" }
  );
});

test("rejects cancelled shelter request", async () => {
  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      makeDependencies({
        getRequestById: async () => ({
          ...request,
          status: "CANCELLED"
        })
      })
    ),
    { code: "REQUEST_NOT_OPEN" }
  );
});

test("retries a transaction conflict successfully", async () => {
  let attempts = 0;
  let reads = 0;

  const dependencies = makeDependencies({
    getInventoryById: async () => {
      reads++;

      return {
        ...inventory,
        version: reads
      };
    },

    reserveClaimAtomically: async (
      records,
      inventorySnapshot
    ) => {
      attempts++;

      if (attempts === 1) {
        throw makeConflict();
      }

      assert.equal(inventorySnapshot.version, 2);

      return records.claim;
    }
  });

  const result = await reserveClaim(
    input,
    volunteerId,
    key,
    dependencies
  );

  assert.equal(result.replayed, false);
  assert.equal(attempts, 2);
  assert.equal(reads, 2);
});

test("stops after maximum transaction attempts", async () => {
  let attempts = 0;

  const dependencies = makeDependencies({
    reserveClaimAtomically: async () => {
      attempts++;
      throw makeConflict();
    }
  });

  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      dependencies
    ),
    { code: "RESERVATION_CONFLICT" }
  );

  assert.equal(attempts, 3);
});

test("recovers existing claim after lost response", async () => {
  let savedClaim = null;

  const dependencies = makeDependencies({
    getClaimById: async () => savedClaim,

    reserveClaimAtomically: async records => {
      savedClaim = records.claim;

      throw new Error("Network response lost");
    }
  });

  const result = await reserveClaim(
    input,
    volunteerId,
    key,
    dependencies
  );

  assert.equal(result.replayed, true);
  assert.deepEqual(result.claim, savedClaim);
});

test("does not retry unexpected database errors", async () => {
  let attempts = 0;

  const dependencies = makeDependencies({
    reserveClaimAtomically: async () => {
      attempts++;

      throw new Error("Database unavailable");
    }
  });

  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      dependencies
    ),
    /Database unavailable/
  );

  assert.equal(attempts, 1);
});

test("revalidates stock after transaction conflict", async () => {
  let reads = 0;
  let writes = 0;

  const dependencies = makeDependencies({
    getInventoryById: async () => {
      reads++;

      if (reads === 1) {
        return { ...inventory };
      }

      return {
        ...inventory,
        availableQuantity: 10,
        reservedQuantity: 90,
        version: 2
      };
    },

    reserveClaimAtomically: async () => {
      writes++;
      throw makeConflict();
    }
  });

  await assert.rejects(
    () => reserveClaim(
      input,
      volunteerId,
      key,
      dependencies
    ),
    { code: "INSUFFICIENT_STOCK" }
  );

  assert.equal(reads, 2);
  assert.equal(writes, 1);
});
