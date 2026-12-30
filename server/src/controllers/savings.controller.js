const savingsService = require("../services/savings/savings.service");
const currencyService = require("../services/savings/currency.service");
const planService = require("../services/savings/plan.service");
const extraService = require("../services/savings/extra.service");
const additionalService = require("../services/savings/additional.service");
const reminderSettings = require("../services/savings/reminderSettings.service");

/**
 * Express 5 passes a rejected promise to the global error handler, which
 * sends 4xx messages and hides the details of anything else.
 */
const getYears = async (req, res) => {
  const data = await savingsService.getYears(req.user.id);
  res.status(200).json({ success: true, data });
};

/** Answers like getYears: the range and the year to open depend on it. */
const setStartDate = async (req, res) => {
  await planService.setStartDate(req.user.id, req.body);
  const data = await savingsService.getYears(req.user.id);
  res.status(200).json({ success: true, message: "Start date saved", data });
};

const setCurrency = async (req, res) => {
  const data = await currencyService.setCurrency(req.user.id, req.body);
  res.status(200).json({ success: true, message: "Currency saved", data });
};

const getYear = async (req, res) => {
  const data = await savingsService.getYear(req.user.id, req.params.year);
  res.status(200).json({ success: true, data });
};

const setEntry = async (req, res) => {
  const data = await savingsService.setEntry(
    req.user.id,
    req.params.year,
    req.params.day,
    req.body
  );
  res.status(200).json({
    success: true,
    message: "Savings updated successfully",
    data,
  });
};

const getHistory = async (req, res) => {
  const data = await savingsService.getHistory(
    req.user.id,
    req.params.year,
    req.query
  );
  res.status(200).json({ success: true, data });
};

const getExtra = async (req, res) => {
  const data = await extraService.getBalance(req.user.id);
  res.status(200).json({ success: true, data });
};

const getExtraTransactions = async (req, res) => {
  const data = await extraService.getTransactions(req.user.id, req.query);
  res.status(200).json({ success: true, data });
};

/** 201 for a new transaction, 200 when a retry finds it already done. */
const sendTransaction = (res, message, { replayed, ...data }) => {
  if (replayed) res.set("Idempotent-Replayed", "true");
  res.status(replayed ? 200 : 201).json({ success: true, message, data });
};

const deposit = async (req, res) => {
  const result = await extraService.deposit(
    req.user.id,
    req.body,
    req.get("Idempotency-Key")
  );
  sendTransaction(res, "Added to Extra Savings", result);
};

const allocate = async (req, res) => {
  const result = await extraService.allocate(
    req.user.id,
    req.params.year,
    req.params.day,
    req.body,
    req.get("Idempotency-Key")
  );
  sendTransaction(res, "Extra Savings used", result);
};

const reverseTransaction = async (req, res) => {
  const result = await extraService.reverse(req.user.id, req.params.id);
  sendTransaction(res, "Transaction reversed", result);
};

const getDay = async (req, res) => {
  const data = await additionalService.getDay(
    req.user.id,
    req.params.year,
    req.params.day
  );
  res.status(200).json({ success: true, data });
};

const addAdditional = async (req, res) => {
  const result = await additionalService.add(
    req.user.id,
    req.params.year,
    req.params.day,
    req.body,
    req.get("Idempotency-Key")
  );
  sendTransaction(res, "Amount added", result);
};

const reverseAdditional = async (req, res) => {
  const result = await additionalService.reverse(req.user.id, req.params.id);
  sendTransaction(res, "Transaction reversed", result);
};

const getReminders = async (req, res) => {
  const data = await reminderSettings.getSettings(req.user.id);
  res.status(200).json({ success: true, data });
};

const updateReminders = async (req, res) => {
  const data = await reminderSettings.updateSettings(req.user.id, req.body);
  res.status(200).json({
    success: true,
    message: "Reminder settings saved",
    data,
  });
};

const sendReminderCode = async (req, res) => {
  const data = await reminderSettings.sendCode(req.user.id);
  res.status(200).json({
    success: true,
    message: data.emailVerified ? "Email already confirmed" : "Code sent",
    data,
  });
};

const viewReminderCode = async (req, res) => {
  const data = await reminderSettings.viewCode(req.body);
  res.set("Cache-Control", "no-store");
  res.status(200).json({ success: true, data });
};

const confirmReminderCode = async (req, res) => {
  const data = await reminderSettings.confirmCode(req.user.id, req.body);
  res.status(200).json({ success: true, message: "Email confirmed", data });
};

module.exports = {
  getYears,
  setStartDate,
  setCurrency,
  getYear,
  setEntry,
  getHistory,
  getExtra,
  getExtraTransactions,
  deposit,
  allocate,
  reverseTransaction,
  getDay,
  addAdditional,
  reverseAdditional,
  getReminders,
  updateReminders,
  sendReminderCode,
  viewReminderCode,
  confirmReminderCode,
};
