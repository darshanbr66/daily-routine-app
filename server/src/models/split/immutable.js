const mongoose = require("mongoose");

/**
 * Append-only guard for Split & Settle audit collections (database design
 * §1.3, §6). A split-local copy of the Notes pattern in models/immutable.js,
 * so the Notes module is not modified.
 *
 * No model or document helper may change or delete an existing record.
 * The only allowed bulk delete is the purge of one deleted group, with a
 * filter of exactly { group: <id> } (database design §5). Raw driver
 * access (Model.collection.*) bypasses this by design; the application
 * never uses it for these collections.
 */
const BLOCKED_QUERY_OPS = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "findOneAndDelete",
  "deleteOne",
];

const immutableError = () => {
  const error = new Error("Split & Settle history records cannot be changed.");
  error.status = 403;
  return error;
};

const isSingleGroupFilter = (filter = {}) => {
  const keys = Object.keys(filter);
  return (
    keys.length === 1 &&
    keys[0] === "group" &&
    (filter.group instanceof mongoose.Types.ObjectId ||
      (typeof filter.group === "string" && mongoose.isValidObjectId(filter.group)))
  );
};

const preventMutation = (schema) => {
  const block = function blockMutation() {
    throw immutableError();
  };

  for (const op of BLOCKED_QUERY_OPS) {
    schema.pre(op, { query: true, document: false }, block);
  }
  schema.pre("updateOne", { document: true, query: false }, block);
  schema.pre("deleteOne", { document: true, query: false }, block);
  schema.pre("bulkWrite", block);

  schema.pre("deleteMany", function guardDeleteMany() {
    if (!isSingleGroupFilter(this.getFilter())) throw immutableError();
  });

  schema.pre("save", function blockResave() {
    if (!this.isNew) throw immutableError();
  });
};

module.exports = { preventMutation, isSingleGroupFilter };
