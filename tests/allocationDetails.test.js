
const test = require("node:test");
const assert = require("node:assert/strict");

const { GetCommand } = require(
  "../backend/node_modules/@aws-sdk/lib-dynamodb"
);

const TABLES = require("../backend/config/tables");

const {
  enrichAllocations,
} = require("../backend/services/allocationDetails.service");

function createMockClient({
  requests = {},
  shelters = {},
} = {}) {
  const calls = [];

  const client = {
    async send(command) {
      assert.ok(command instanceof GetCommand);

      const input = command.input;

      calls.push(input);

      assert.equal(input.ConsistentRead, true);

      if (input.TableName === TABLES.REQUESTS) {
        return {
          Item: requests[input.Key.requestId],
        };
      }

      if (input.TableName === TABLES.SHELTERS) {
        return {
          Item: shelters[input.Key.shelterId],
        };
      }

      throw new Error("Unexpected database operation");
    },
  };

  return { client, calls };
}

function createAllocation(
  allocationId = "A-001",
  requestId = "R-001"
) {
  return {
    allocationId,
    claimId: "C-001",
    requestId,
    quantity: 10,
    deliveredQuantity: 10,
    status: "DELIVERED",
  };
}

// Test 1: Fulfilled request
test("resolves shelter name for fulfilled request", async () => {
  const { client, calls } = createMockClient({
    requests: {
      "R-001": {
        requestId: "R-001",
        shelterId: "SH-001",
        status: "FULFILLED",
        remainingQuantity: 0,
      },
    },
    shelters: {
      "SH-001": {
        shelterId: "SH-001",
        name: "Hope Shelter",
        representativeId: "private-user-id",
      },
    },
  });

  const allocation = createAllocation();

  const result = await enrichAllocations(
    [allocation],
    client
  );

  assert.deepEqual(result, [
    {
      ...allocation,
      shelterId: "SH-001",
      shelterName: "Hope Shelter",
    },
  ]);

  assert.equal(calls.length, 2);

  assert.equal(
    result[0].representativeId,
    undefined
  );

  assert.equal(allocation.shelterName, undefined);
});

// Test 2: Fully committed request
test("resolves fully committed request with zero remaining demand", async () => {
  const { client } = createMockClient({
    requests: {
      "R-001": {
        requestId: "R-001",
        shelterId: "SH-001",
        status: "OPEN",
        requiredQuantity: 10,
        committedQuantity: 10,
        remainingQuantity: 0,
      },
    },
    shelters: {
      "SH-001": {
        name: "Hope Shelter",
      },
    },
  });

  const result = await enrichAllocations(
    [createAllocation()],
    client
  );

  assert.equal(
    result[0].shelterName,
    "Hope Shelter"
  );
});

// Test 3: Multiple destinations
test("resolves multiple destination shelters", async () => {
  const { client } = createMockClient({
    requests: {
      "R-001": { shelterId: "SH-001" },
      "R-002": { shelterId: "SH-002" },
      "R-003": { shelterId: "SH-003" },
    },
    shelters: {
      "SH-001": { name: "Hope Shelter" },
      "SH-002": { name: "Sunrise Shelter" },
      "SH-003": { name: "Care Shelter" },
    },
  });

  const result = await enrichAllocations(
    [
      createAllocation("A-001", "R-001"),
      createAllocation("A-002", "R-002"),
      createAllocation("A-003", "R-003"),
    ],
    client
  );

  assert.deepEqual(
    result.map((item) => item.shelterName),
    [
      "Hope Shelter",
      "Sunrise Shelter",
      "Care Shelter",
    ]
  );
});

// Test 4: Cached database reads
test("avoids duplicate request and shelter reads", async () => {
  const { client, calls } = createMockClient({
    requests: {
      "R-001": { shelterId: "SH-001" },
      "R-002": { shelterId: "SH-001" },
    },
    shelters: {
      "SH-001": { name: "Hope Shelter" },
    },
  });

  const result = await enrichAllocations(
    [
      createAllocation("A-001", "R-001"),
      createAllocation("A-002", "R-001"),
      createAllocation("A-003", "R-002"),
    ],
    client
  );

  assert.equal(result.length, 3);

  const requestReads = calls.filter(
    (call) => call.TableName === TABLES.REQUESTS
  );

  const shelterReads = calls.filter(
    (call) => call.TableName === TABLES.SHELTERS
  );

  assert.equal(requestReads.length, 2);
  assert.equal(shelterReads.length, 1);
  assert.equal(calls.length, 3);
});

// Test 5: Missing request
test("handles missing request safely", async () => {
  const { client, calls } = createMockClient();

  const allocation = createAllocation();

  const result = await enrichAllocations(
    [allocation],
    client
  );

  assert.deepEqual(result, [
    {
      ...allocation,
      shelterId: null,
      shelterName: null,
    },
  ]);

  assert.equal(calls.length, 1);
});

// Test 6: Missing shelter
test("preserves shelter ID when shelter is missing", async () => {
  const { client } = createMockClient({
    requests: {
      "R-001": {
        shelterId: "SH-001",
      },
    },
  });

  const result = await enrichAllocations(
    [createAllocation()],
    client
  );

  assert.equal(result[0].shelterId, "SH-001");
  assert.equal(result[0].shelterName, null);
});

// Test 7: Empty allocations
test("returns empty allocations without database reads", async () => {
  const { client, calls } = createMockClient();

  const result = await enrichAllocations([], client);

  assert.deepEqual(result, []);
  assert.equal(calls.length, 0);
});

// Test 8: Database failure
test("propagates unexpected database failures", async () => {
  const client = {
    async send() {
      throw new Error("Database unavailable");
    },
  };

  await assert.rejects(
    () => enrichAllocations(
      [createAllocation()],
      client
    ),
    /Database unavailable/
  );
});
