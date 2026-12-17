
const REQUEST_STATUS = Object.freeze({
  OPEN: "OPEN",
  FULFILLED: "FULFILLED",
  CANCELLED: "CANCELLED"
});

const URGENCY_LEVELS = Object.freeze({
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW"
});

module.exports = {
  REQUEST_STATUS,
  URGENCY_LEVELS
};
