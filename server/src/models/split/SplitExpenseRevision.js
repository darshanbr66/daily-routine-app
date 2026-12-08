const mongoose = require("mongoose");

const { preventMutation } = require("./immutable");

const { Schema } = mongoose;

/**
 * Immutable expense revision (database design §3.3): one per version.
 * The snapshot holds member ids, amounts and user-entered text only —
 * never user ids, names or emails (ADR-017).
 */
const splitExpenseRevisionSchema = new Schema(
  {
    expense: { type: Schema.Types.ObjectId, ref: "SplitExpense", required: true },
    group: { type: Schema.Types.ObjectId, ref: "SplitGroup", required: true },
    version: { type: Number, required: true },
    action: { type: String, enum: ["created", "updated", "deleted", "restored"], required: true },
    snapshot: { type: Schema.Types.Mixed, required: true },
    actorUser: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actorMember: { type: Schema.Types.ObjectId, default: null },
    actorRole: { type: String, enum: ["owner", "admin", "member"], required: true },
    reason: { type: String, default: null, maxlength: 200 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "split_expense_revisions" }
);

splitExpenseRevisionSchema.index({ expense: 1, version: 1 }, { unique: true });

preventMutation(splitExpenseRevisionSchema);

module.exports = mongoose.model("SplitExpenseRevision", splitExpenseRevisionSchema);
