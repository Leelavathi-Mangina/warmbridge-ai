
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  saveRequest,
  getRequestById
} = require("../backend/repositories/request.repository");

const {
  createRequestRecord
} = require("../backend/services/request.service");

const TABLES = require("../backend/config/tables");

const validInput = {
  shelterId: "SH-001",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  requiredQuantity: 100,
  urgency: "HIGH"
};

test("sends correct conditional request write", async () => {
  const request = createRequestRecord(validInput);

  const mockClient = {
    send: async (command) => {
      assert.equal(
        command.constructor.name,
        "PutCommand"
      );

      assert.equal(
        command.input.TableName,
        TABLES.REQUESTS
      );

      assert.deepEqual(
        command.input.Item,
        request
      );

      assert.equal(
        command.input.ConditionExpression,
        "attribute_not_exists(requestId)"
      );

      return {};
    }
  };

  const result = await saveRequest(
    request,
    mockClient
  );

  assert.deepEqual(result, request);
});

test("rejects inconsistent remaining demand", async () => {
  const request = createRequestRecord(validInput);

  request.remainingQuantity = 200;

  let databaseCalled = false;

  const mockClient = {
    send: async () => {
      databaseCalled = true;
    }
  };

  await assert.rejects(
    () => saveRequest(request, mockClient),
    /Request consistency violation/
  );

  assert.equal(databaseCalled, false);
});

test("rejects negative commitment before database write", async () => {
  const request = createRequestRecord(validInput);

  request.committedQuantity = -10;

  let databaseCalled = false;

  const mockClient = {
    send: async () => {
      databaseCalled = true;
    }
  };

  await assert.rejects(
    () => saveRequest(request, mockClient),
    /Request consistency violation/
  );

  assert.equal(databaseCalled, false);
});

test("retrieves request using its partition key", async () => {
  const request = createRequestRecord(validInput);

  const mockClient = {
    send: async (command) => {
      assert.equal(
        command.constructor.name,
        "GetCommand"
      );

      assert.equal(
        command.input.TableName,
        TABLES.REQUESTS
      );

      assert.deepEqual(command.input.Key, {
        requestId: request.requestId
      });

      assert.equal(
        command.input.ConsistentRead,
        true
      );

      return { Item: request };
    }
  };

  const result = await getRequestById(
    request.requestId,
    mockClient
  );

  assert.deepEqual(result, request);
});

test("returns null when request does not exist", async () => {
  const mockClient = {
    send: async () => ({})
  };

  const result = await getRequestById(
    "NON-EXISTENT-ID",
    mockClient
  );

  assert.equal(result, null);
});

test("propagates database write failures", async () => {
  const request = createRequestRecord(validInput);

  const mockClient = {
    send: async () => {
      throw new Error("Database write failed");
    }
  };

  await assert.rejects(
    () => saveRequest(request, mockClient),
    /Database write failed/
  );
});
