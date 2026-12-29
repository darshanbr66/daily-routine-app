import api from "@/api/axios";

/**
 * Year range, default year and years with savings
 */
export const getSavingsYears = async () => {
  const response = await api.get("/savings/years");
  return response.data.data;
};

/**
 * Every day of one year, with its summary
 */
export const getSavingsYear = async (year) => {
  const response = await api.get(`/savings/years/${year}`);
  return response.data.data;
};

/**
 * Mark one day as saved or unsaved
 */
export const setSavingsEntry = async ({ year, day, saved }) => {
  const response = await api.put(
    `/savings/years/${year}/entries/${day}`,
    { saved }
  );
  return response.data.data;
};

/**
 * One day and the transactions that make up its money
 */
export const getSavingsDay = async ({ year, day }) => {
  const response = await api.get(`/savings/years/${year}/entries/${day}`);
  return response.data.data;
};

/**
 * Another amount for a saved day, and its correction. requestKey: as for
 * Extra Savings below.
 */
export const addAdditional = async ({ year, day, amount, requestKey }) => {
  const response = await api.post(
    `/savings/years/${year}/entries/${day}/additional`,
    { amount },
    { headers: { "Idempotency-Key": requestKey } }
  );
  return response.data.data;
};

export const reverseAdditional = async (id) => {
  const response = await api.post(`/savings/additional/${id}/reversal`);
  return response.data.data;
};

/**
 * One page of a year's audit history, newest first. action ("saved",
 * "unsaved" or "additional") and day narrow it down.
 */
export const getSavingsHistory = async ({
  year,
  action,
  day,
  cursor,
}) => {
  const response = await api.get(`/savings/years/${year}/history`, {
    params: {
      action: action || undefined,
      day: day || undefined,
      cursor: cursor || undefined,
    },
  });
  return response.data.data;
};

/**
 * Extra Savings: balance, ledger and transactions
 */
export const getExtraBalance = async () => {
  const response = await api.get("/savings/extra");
  return response.data.data;
};

export const getExtraTransactions = async ({ cursor }) => {
  const response = await api.get("/savings/extra/transactions", {
    params: cursor ? { cursor } : {},
  });
  return response.data.data;
};

/**
 * requestKey: the same for every retry of one request, so the server
 * never does it twice
 */
export const depositExtra = async ({ amount, requestKey }) => {
  const response = await api.post(
    "/savings/extra/deposits",
    { amount },
    { headers: { "Idempotency-Key": requestKey } }
  );
  return response.data.data;
};

export const allocateExtra = async ({ year, day, amount, requestKey }) => {
  const response = await api.post(
    `/savings/years/${year}/entries/${day}/allocations`,
    { amount },
    { headers: { "Idempotency-Key": requestKey } }
  );
  return response.data.data;
};

export const reverseExtraTransaction = async (id) => {
  const response = await api.post(
    `/savings/extra/transactions/${id}/reversal`
  );
  return response.data.data;
};

/**
 * Email reminder settings. Each call answers with all of them.
 */
export const getReminderSettings = async () => {
  const response = await api.get("/savings/reminders");
  return response.data.data;
};

export const updateReminderSettings = async (changes) => {
  const response = await api.patch("/savings/reminders", changes);
  return response.data.data;
};

/** The code goes to the account's own address */
export const sendReminderCode = async () => {
  const response = await api.post("/savings/reminders/email-code");
  return response.data.data;
};

export const confirmReminderCode = async (code) => {
  const response = await api.post("/savings/reminders/email-code/confirm", {
    code,
  });
  return response.data.data;
};
