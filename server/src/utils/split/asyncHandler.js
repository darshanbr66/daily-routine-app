/**
 * Wraps an async Express handler so a rejected promise reaches the
 * module error middleware (backend architecture §1).
 */
const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

module.exports = { asyncHandler };
