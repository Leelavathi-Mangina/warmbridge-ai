
const { randomUUID } = require("node:crypto");

const {
  createRequestSchema
} = require("../schemas/request.schema");

const {
  REQUEST_STATUS
} = require("../constants/request");

const {
  calculateRemainingDemand
} = require("../utils/requestDemand");

function createRequestRecord(input) {
  const data = createRequestSchema.parse(input);

  const now = new Date().toISOString();

  const request = {
    requestId: randomUUID(),

    shelterId: data.shelterId,
    itemType: data.itemType,
    sizeCategory: data.sizeCategory,

    requiredQuantity: data.requiredQuantity,
    committedQuantity: 0,
    deliveredQuantity: 0,

    urgency: data.urgency,
    notes: data.notes || "",

    status: REQUEST_STATUS.OPEN,

    version: 1,

    createdAt: now,
    updatedAt: now
  };

  request.remainingQuantity =
    calculateRemainingDemand(request);

  return request;
}

module.exports = {
  createRequestRecord
};
