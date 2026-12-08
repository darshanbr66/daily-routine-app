const SplitGroup = require("../../models/split/SplitGroup");
const { SplitError, financialError } = require("../../utils/split/SplitError");
const engine = require("./engine");
const access = require("./access.service");
const v = require("./validation");
const { lockedError } = require("./groupGate");
const { readPayers } = require("./expenseInput");

/**
 * POST /preview (ADR-011 revised): the server engine computes a split for
 * the add/edit sheet. Nothing is stored and the result is never
 * authoritative — saving recomputes everything. Engine refusals keep
 * their codes and details (e.g. differenceMinor), which the UI shows as
 * "₹x left to assign".
 *
 * Members must belong to the group (unknown ids → MEMBER_NOT_IN_GROUP);
 * whether a former member may appear is decided when saving.
 */
const preview = async (user, body) => {
  v.requireBody(body, "body", ["groupId", "amountMinor", "currency", "payers", "payersEqually", "splitMethod", "splitInput"], [
    "groupId",
    "amountMinor",
    "currency",
    "splitMethod",
    "splitInput",
  ]);
  const groupId = v.objectId(body.groupId, "Group");
  const group = await SplitGroup.findById(groupId, { members: 1, currency: 1, status: 1, financialLock: 1 }).lean();
  const resolved = access.resolveAccess(group, user.id);
  if (!resolved) throw new SplitError(404, "NOT_FOUND", "Group not found.");
  if (resolved.level !== "active") {
    throw new SplitError(403, "READ_ONLY_FORMER_MEMBER", "You are no longer a member of this group, so you can only view it.");
  }
  // R7: no split figures for a locked group (expenses can't be added there anyway)
  if (group.financialLock && group.financialLock.state === "locked") throw lockedError(group.financialLock);
  if (body.currency !== group.currency) {
    engine.requireEnabledCurrency(body.currency);
    throw financialError("CURRENCY_MISMATCH", `This group uses ${group.currency}.`, { currency: body.currency, groupCurrency: group.currency });
  }

  const payers = readPayers(body);

  const result = engine.computeExpense({
    amountMinor: body.amountMinor,
    currency: body.currency,
    payers,
    splitMethod: body.splitMethod,
    splitInput: body.splitInput,
  });

  const memberIds = new Set(group.members.map((m) => String(m._id)));
  for (const row of [...result.payers, ...result.shares]) {
    if (!memberIds.has(row.memberId)) {
      throw financialError("MEMBER_NOT_IN_GROUP", "Everyone in the expense must be a member of this group.", { memberId: row.memberId });
    }
  }
  return result;
};

module.exports = { preview };
