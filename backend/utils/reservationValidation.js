
const AppError = require("./AppError");

const {
  REQUEST_STATUS
} = require("../constants/request");

const {
  isInventoryConsistent
} = require("./inventoryInvariant");

const {
  calculateRemainingDemand
} = require("./requestDemand");

function validateReservation(
  inventory,
  request,
  quantity
) {
  if (!inventory) {
    throw new AppError(
      "Inventory bundle not found",
      404,
      "INVENTORY_NOT_FOUND"
    );
  }

  if (!request) {
    throw new AppError(
      "Shelter request not found",
      404,
      "REQUEST_NOT_FOUND"
    );
  }

  if (!isInventoryConsistent(inventory)) {
    throw new AppError(
      "Inventory consistency violation",
      500,
      "INVENTORY_INCONSISTENT"
    );
  }

  const demandQuantities = [
    request.requiredQuantity,
    request.committedQuantity,
    request.deliveredQuantity,
    request.remainingQuantity
  ];

  const validDemand = demandQuantities.every(
    quantity =>
      Number.isSafeInteger(quantity) &&
      quantity >= 0
  );

  if (
    !validDemand ||
    request.remainingQuantity !==
      calculateRemainingDemand(request)
  ) {
    throw new AppError(
      "Request consistency violation",
      500,
      "REQUEST_INCONSISTENT"
    );
  }

  if (request.status !== REQUEST_STATUS.OPEN) {
    throw new AppError(
      "Shelter request is not open",
      409,
      "REQUEST_NOT_OPEN"
    );
  }

  if (inventory.itemType !== request.itemType) {
    throw new AppError(
      "Inventory item does not match shelter request",
      409,
      "ITEM_TYPE_MISMATCH"
    );
  }

  if (
    inventory.sizeCategory !==
    request.sizeCategory
  ) {
    throw new AppError(
      "Inventory size does not match shelter request",
      409,
      "SIZE_MISMATCH"
    );
  }

  if (inventory.availableQuantity < quantity) {
    throw new AppError(
      "Insufficient available inventory",
      409,
      "INSUFFICIENT_STOCK"
    );
  }

  if (request.remainingQuantity < quantity) {
    throw new AppError(
      "Reservation exceeds remaining shelter demand",
      409,
      "INSUFFICIENT_DEMAND"
    );
  }
}

module.exports = {
  validateReservation
};
