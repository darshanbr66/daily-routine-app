const crypto = require("node:crypto");

const mongoose = require("mongoose");
const multer = require("multer");
const sharp = require("sharp");

const { IMAGE_KEY_RE } = require("./blocks");

/**
 * Images in announcements. Every upload is decoded and encoded again, so
 * only pixels are kept: no location, camera data or hidden content. They
 * are public (mail apps don't sign in) under a random name.
 */
// nginx on the VPS refuses bodies over 1 MB (docs/10_Deployment.md)
const MAX_UPLOAD_BYTES = 900 * 1024;
const MAX_WIDTH = 1200;
const MAX_PIXELS = 25_000_000;
const FORMATS = ["jpeg", "png", "webp"];

const failure = (status, message) => Object.assign(new Error(message), { status });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0 },
}).single("file");

const receiveImage = (req, res, next) =>
  upload(req, res, (error) => {
    if (!error) return next();
    return next(
      error.code === "LIMIT_FILE_SIZE"
        ? failure(400, "The image is too large. Use one up to 900 KB.")
        : failure(400, "The image could not be uploaded.")
    );
  });

const bucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "announcementImages" });

const reencode = async (buffer) => {
  try {
    const image = sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: "warning" });
    const { format, hasAlpha } = await image.metadata();
    if (!FORMATS.includes(format)) throw new Error("unsupported");
    const resized = image.rotate().resize({ width: MAX_WIDTH, withoutEnlargement: true });
    return hasAlpha
      ? { data: await resized.png().toBuffer(), contentType: "image/png" }
      : { data: await resized.jpeg({ quality: 82 }).toBuffer(), contentType: "image/jpeg" };
  } catch {
    throw failure(400, "This image can't be used. Choose a JPEG, PNG or WebP image.");
  }
};

/** @returns the key to put in an image block */
const saveImage = async (file) => {
  if (!file) throw failure(400, "Choose an image.");
  const { data, contentType } = await reencode(file.buffer);
  const key = crypto.randomBytes(24).toString("base64url");
  await new Promise((resolve, reject) => {
    const stream = bucket().openUploadStream(key, { metadata: { contentType } });
    stream.once("error", reject);
    stream.once("finish", resolve);
    stream.end(data);
  });
  return key;
};

const openImage = async (key) => {
  if (!IMAGE_KEY_RE.test(key)) return null;
  const [file] = await bucket().find({ filename: key }).limit(1).toArray();
  return file && {
    contentType: file.metadata.contentType,
    length: file.length,
    stream: bucket().openDownloadStream(file._id),
  };
};

/** Deletes images uploaded before `before` that no announcement uses. */
const deleteUnused = async (before, isUsed) => {
  const files = await bucket().find({ uploadDate: { $lt: before } }).toArray();
  for (const file of files) {
    if (!(await isUsed(file.filename))) await bucket().delete(file._id);
  }
};

module.exports = { receiveImage, saveImage, openImage, deleteUnused, MAX_UPLOAD_BYTES };
