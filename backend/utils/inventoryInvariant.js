
function isInventoryConsistent(inventory) {
  const {
    totalQuantity,
    availableQuantity,
    reservedQuantity,
    inTransitQuantity,
    deliveredQuantity
  } = inventory;

  const quantities = [
    totalQuantity,
    availableQuantity,
    reservedQuantity,
    inTransitQuantity,
    deliveredQuantity
  ];

  const validQuantities = quantities.every(
    quantity =>
      Number.isSafeInteger(quantity) && quantity >= 0
  );

  if (!validQuantities) {
    return false;
  }

  return totalQuantity ===
    availableQuantity +
    reservedQuantity +
    inTransitQuantity +
    deliveredQuantity;
}

module.exports = {
  isInventoryConsistent
};
