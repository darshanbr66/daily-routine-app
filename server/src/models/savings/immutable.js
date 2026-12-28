/**
 * Append-only guard for the savings audit log: no model or document
 * helper may change or delete an existing record. A module-local version
 * of the pattern in models/immutable.js, so Notes is not touched.
 *
 * Raw driver access (Model.collection.*) bypasses this by design; the
 * application never uses it for this collection.
 */
const BLOCKED_QUERY_OPS = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "findOneAndDelete",
  "deleteOne",
  "deleteMany",
];

const preventMutation = (schema) => {
  const block = function blockMutation() {
    const error = new Error("Savings history records cannot be changed.");
    error.status = 403;
    throw error;
  };

  for (const op of BLOCKED_QUERY_OPS) {
    schema.pre(op, { query: true, document: false }, block);
  }

  // doc.updateOne(), doc.deleteOne()
  schema.pre("updateOne", { document: true, query: false }, block);
  schema.pre("deleteOne", { document: true, query: false }, block);

  // Model.bulkWrite() skips query middleware
  schema.pre("bulkWrite", block);

  schema.pre("save", function blockResave() {
    if (!this.isNew) block();
  });
};

module.exports = { preventMutation };
