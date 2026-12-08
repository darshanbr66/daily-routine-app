const mongoose = require("mongoose");

/**
 * Split-only GridFS helper for receipts (database design §3.14, ADR-010).
 * The Notes helper `config/gridfs.js` is not used or changed.
 *
 * Chunk writes and final deletes happen OUTSIDE transactions (GridFS
 * streams can't join one); the file's state changes (pending → attached
 * → removed) are made inside the attach/remove transactions through the
 * files collection, so a file is only ever served once committed as
 * attached to its expense.
 */
const BUCKET = "splitReceipts";
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

let bucket = null;
let indexesReady = null;

const getBucket = () => {
  if (!mongoose.connection.db) throw new Error("Database not connected.");
  if (!bucket || bucket.s.db !== mongoose.connection.db) {
    bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
    indexesReady = null;
  }
  return bucket;
};

const filesCollection = () => mongoose.connection.collection(`${BUCKET}.files`);

const ensureIndexes = () => {
  if (!indexesReady) {
    indexesReady = Promise.all([
      filesCollection().createIndex({ "metadata.state": 1, uploadDate: 1 }),
      filesCollection().createIndex({ "metadata.expense": 1 }),
    ]).catch((error) => {
      indexesReady = null;
      throw error;
    });
  }
  return indexesReady;
};

/** Stores sanitized bytes as a `pending` file; resolves with its id. */
const store = async (buffer, metadata) => {
  getBucket();
  await ensureIndexes();
  const id = new mongoose.Types.ObjectId();
  await new Promise((resolve, reject) => {
    const stream = getBucket().openUploadStreamWithId(id, "receipt", { metadata: { ...metadata, state: "pending" } });
    stream.once("error", reject);
    stream.once("finish", resolve);
    stream.end(buffer);
  });
  return id;
};

/** Deletes a file and its chunks; a missing file is fine. */
const remove = async (fileId) => {
  try {
    await getBucket().delete(new mongoose.Types.ObjectId(String(fileId)));
  } catch (error) {
    if (!/FileNotFound|File not found/i.test(String(error && error.message))) throw error;
  }
};

/** Sets the state inside a transaction; returns true when exactly one file changed. */
const setState = async (fileId, from, to, session) => {
  const result = await filesCollection().updateOne(
    { _id: new mongoose.Types.ObjectId(String(fileId)), "metadata.state": from },
    { $set: { "metadata.state": to } },
    { session }
  );
  return result.modifiedCount === 1;
};

const findFile = (fileId, session = null) =>
  filesCollection().findOne({ _id: new mongoose.Types.ObjectId(String(fileId)) }, session ? { session } : {});

const openDownload = (fileId) => getBucket().openDownloadStream(new mongoose.Types.ObjectId(String(fileId)));

/**
 * Deletes `removed` files and `pending` files older than 24 h (database
 * design §5). Bounded by `limit` when called on upload; unbounded from the
 * operator script. Returns the number of files deleted.
 */
const cleanup = async ({ limit = 20, now = Date.now(), dryRun = false } = {}) => {
  const cutoff = new Date(now - PENDING_TTL_MS);
  const cursor = filesCollection()
    .find(
      { $or: [{ "metadata.state": "removed" }, { "metadata.state": "pending", uploadDate: { $lt: cutoff } }] },
      { projection: { _id: 1 } }
    )
    .limit(limit || 0);
  let count = 0;
  for await (const file of cursor) {
    if (!dryRun) await remove(file._id);
    count += 1;
  }
  return count;
};

module.exports = { BUCKET, PENDING_TTL_MS, store, remove, setState, findFile, openDownload, cleanup, filesCollection };
