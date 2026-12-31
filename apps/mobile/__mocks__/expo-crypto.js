let counter = 0;
let callCount = 0;

function randomUUID() {
  callCount += 1;
  counter += 1;
  const tail = counter.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
}

function __getCallCount() {
  return callCount;
}

function __reset() {
  counter = 0;
  callCount = 0;
}

module.exports = { randomUUID, __getCallCount, __reset };
