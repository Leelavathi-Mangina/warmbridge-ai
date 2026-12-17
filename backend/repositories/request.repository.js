
const {
  PutCommand,
  GetCommand
} = require("@aws-sdk/lib-dynamodb");

const docClient = require("../config/dynamodb");
const TABLES = require("../config/tables");

const {
  calculateRemainingDemand
} = require("../utils/requestDemand");

async function saveRequest(request, client = docClient) {
  const quantities = [
    request.requiredQuantity,
    request.committedQuantity,
    request.deliveredQuantity,
    request.remainingQuantity
  ];

  const validQuantities = quantities.every(
    quantity =>
      Number.isSafeInteger(quantity) && quantity >= 0
  );

  if (
    !validQuantities ||
    request.requiredQuantity === 0 ||
    request.remainingQuantity !==
      calculateRemainingDemand(request)
  ) {
    throw new Error("Request consistency violation");
  }

  const command = new PutCommand({
    TableName: TABLES.REQUESTS,

    Item: request,

    ConditionExpression: "attribute_not_exists(requestId)"
  });

  await client.send(command);

  return request;
}

async function getRequestById(requestId, client = docClient) {
  const command = new GetCommand({
    TableName: TABLES.REQUESTS,

    Key: {
      requestId
    },

    ConsistentRead: true
  });

  const result = await client.send(command);

  return result.Item ?? null;
}

module.exports = {
  saveRequest,
  getRequestById
};
