
function calculateRemainingDemand(request) {
  const {
    requiredQuantity,
    committedQuantity,
    deliveredQuantity
  } = request;

  return Math.max(
    0,
    requiredQuantity - committedQuantity - deliveredQuantity
  );
}

function calculateExcessCommitment(request) {
  const {
    requiredQuantity,
    committedQuantity,
    deliveredQuantity
  } = request;

  const outstandingNeed = Math.max(
    0,
    requiredQuantity - deliveredQuantity
  );

  return Math.max(
    0,
    committedQuantity - outstandingNeed
  );
}

module.exports = {
  calculateRemainingDemand,
  calculateExcessCommitment
};
