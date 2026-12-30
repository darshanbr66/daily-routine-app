/** A page of a list. `data` stays a plain array, as before there were pages. */
const paginated = (data, total, { page, limit }, extra = {}) => ({
  success: true,
  count: data.length,
  data,
  pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  ...extra,
});

module.exports = { paginated };
