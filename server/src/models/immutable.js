const mongoose = require("mongoose");

/**
 * Audit records (activity, versions) are append-only: no model or
 * document helper may change or delete an existing record.
 *
 * The one exception is removing the whole history of one note when its
 * owner deletes the note (see purgeNoteHistory): deleteMany is allowed
 * only with a filter of exactly { note: <id> }, so a mistake such as
 * deleteMany({}) can't wipe everyone's history.
 *
 * Raw driver access (Model.collection.*) bypasses this by design; the
 * application never uses it for these collections.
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
  const error = new Error("History records cannot be changed.");
  error.status = 403;
  return error;
};

const isSingleNoteFilter = (filter = {}) => {
  const keys = Object.keys(filter);
  return (
    keys.length === 1 &&
    keys[0] === "note" &&
    // a plain id, not an operator such as { $ne: id } or { $exists: true }
    (filter.note instanceof mongoose.Types.ObjectId ||
      (typeof filter.note === "string" &&
        mongoose.isValidObjectId(filter.note)))
  );
};

const preventMutation = (schema) => {
  const block = function blockMutation() {
    throw immutableError();
  };

  // Model.updateOne(), Query#deleteOne(), ...
  for (const op of BLOCKED_QUERY_OPS) {
    schema.pre(op, { query: true, document: false }, block);
  }

  // doc.updateOne(), doc.deleteOne()
  schema.pre("updateOne", { document: true, query: false }, block);
  schema.pre("deleteOne", { document: true, query: false }, block);

  // Model.bulkWrite() skips query middleware
  schema.pre("bulkWrite", block);

  schema.pre("deleteMany", function guardDeleteMany() {
    if (!isSingleNoteFilter(this.getFilter())) {
      throw immutableError();
    }
  });

  schema.pre("save", function blockResave() {
    if (!this.isNew) {
      throw immutableError();
    }
  });
};

module.exports = { preventMutation };
