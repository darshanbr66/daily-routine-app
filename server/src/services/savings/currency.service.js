const { DEFAULT_CURRENCY } = require("../../models/savings/SavingsSettings");
const settingsRepository = require("../../repositories/savingsSettings.repository");
const { parseCurrency } = require("./validation");

const getCurrency = async (userId) =>
  (await settingsRepository.getSettings(userId))?.currency ?? DEFAULT_CURRENCY;

/** Display only: no amount is read, converted or written. */
const setCurrency = async (userId, body) => {
  const currency = parseCurrency(body);
  await settingsRepository.saveSettings(userId, { currency });
  return { currency };
};

module.exports = { getCurrency, setCurrency };
