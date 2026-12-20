
const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");
const { GetCommand } = require("@aws-sdk/lib-dynamodb");

async function enrichAllocations(
  allocations,
  client = docClient
) {
  const requestCache = new Map();
  const shelterCache = new Map();

  function getCachedRecord(cache, tableName, keyName, id) {
    if (!cache.has(id)) {
      cache.set(
        id,
        client
          .send(
            new GetCommand({
              TableName: tableName,
              Key: {
                [keyName]: id,
              },
              ConsistentRead: true,
            })
          )
          .then((result) => result.Item ?? null)
      );
    }

    return cache.get(id);
  }

  return Promise.all(
    allocations.map(async (allocation) => {
      const request = await getCachedRecord(
        requestCache,
        TABLES.REQUESTS,
        "requestId",
        allocation.requestId
      );

      if (!request?.shelterId) {
        return {
          ...allocation,
          shelterId: null,
          shelterName: null,
        };
      }

      const shelter = await getCachedRecord(
        shelterCache,
        TABLES.SHELTERS,
        "shelterId",
        request.shelterId
      );

      return {
        ...allocation,
        shelterId: request.shelterId,
        shelterName: shelter?.name ?? null,
      };
    })
  );
}

module.exports = {
  enrichAllocations,
};
