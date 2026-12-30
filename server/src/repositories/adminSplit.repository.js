const mongoose = require("mongoose");

const SplitExpense = require("../models/split/SplitExpense");
const SplitGroup = require("../models/split/SplitGroup");
const SplitSettlement = require("../models/split/SplitSettlement");

/**
 * How much a user uses Split & Settle: counts and nothing else, by
 * decision (docs/split-settle/split-settle-security-architecture.md §3.4).
 * Never add amounts, names, descriptions or ids here.
 */
const countActivity = async (userId) => {
  const user = new mongoose.Types.ObjectId(String(userId));
  const isMember = (status) => ({ members: { $elemMatch: { user, status } } });
  const groups = { status: { $ne: "deleted" } };
  const [activeGroups, pastGroups, expensesAdded, personalExpenses, pendingSettlements] =
    await Promise.all([
      SplitGroup.countDocuments({ ...groups, ...isMember("active") }),
      SplitGroup.countDocuments({
        ...groups,
        ...isMember({ $in: ["left", "removed"] }),
        $nor: [isMember("active")],
      }),
      SplitExpense.countDocuments({ createdBy: user, scope: { $ne: "personal" }, status: "active" }),
      SplitExpense.countDocuments({ owner: user, scope: "personal", status: "active" }),
      SplitSettlement.countDocuments({
        status: "pending",
        $or: [{ payerUser: user }, { receiverUser: user }],
      }),
    ]);
  return { activeGroups, pastGroups, expensesAdded, personalExpenses, pendingSettlements };
};

module.exports = { countActivity };
