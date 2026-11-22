const mongoose = require("mongoose");

const BUCKET_NAME = "noteAttachments";

let bucket = null;

/**
 * Lazily create the GridFS bucket once the
 * MongoDB connection is ready.
 */
const getBucket = () => {
  if (!mongoose.connection.db) {
    throw new Error("Database not connected.");
  }

  if (!bucket) {
    bucket = new mongoose.mongo.GridFSBucket(
      mongoose.connection.db,
      { bucketName: BUCKET_NAME }
    );
  }

  return bucket;
};

const toObjectId = (id) =>
  new mongoose.Types.ObjectId(String(id));

/**
 * Upload a buffer to GridFS. Resolves with the new file id.
 */
const uploadBuffer = (buffer, filename, metadata = {}) =>
  new Promise((resolve, reject) => {
    const uploadStream = getBucket().openUploadStream(
      filename,
      { metadata }
    );

    uploadStream.once("error", reject);
    uploadStream.once("finish", () =>
      resolve(uploadStream.id)
    );

    uploadStream.end(buffer);
  });

/**
 * Find a stored file's info document.
 */
const findFile = async (fileId) => {
  const files = await getBucket()
    .find({ _id: toObjectId(fileId) })
    .limit(1)
    .toArray();

  return files[0] || null;
};

const openDownloadStream = (fileId) =>
  getBucket().openDownloadStream(toObjectId(fileId));

/**
 * Delete a file; ignores files that are already gone.
 */
const deleteFile = async (fileId) => {
  try {
    await getBucket().delete(toObjectId(fileId));
  } catch (error) {
    if (!/not found/i.test(error.message)) {
      throw error;
    }
  }
};

module.exports = {
  uploadBuffer,
  findFile,
  openDownloadStream,
  deleteFile,
};
