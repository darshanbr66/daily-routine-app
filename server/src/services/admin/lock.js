const crypto = require("node:crypto");

const AdminLock = require("../../models/AdminLock");

const DUPLICATE_KEY = 11000;

/**
 * First step of every role or status change. All of them write this one
 * document, so MongoDB lets only one commit at a time and makes the others
 * start again from what it left behind. Counting administrators without it
 * would let two of them demote each other at the same moment.
 */
const lockAdmins = async (session) => {
  await AdminLock.updateOne(
    { _id: "admins" },
    { $inc: { changes: 1 } },
    { upsert: true, session }
  );
};

/**
 * Takes a named lock for `ms`, unless someone holds it. Expiry uses the
 * database's clock, so machines with wrong clocks can't overlap.
 * @returns the lock to pass to renew and release, or null
 */
const acquire = async (id, ms) => {
  const token = crypto.randomBytes(12).toString("hex");
  try {
    await AdminLock.collection.updateOne(
      { _id: id },
      { $setOnInsert: { changes: 0, token: null, expiresAt: null } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error; // created by another run
  }
  const { matchedCount } = await AdminLock.collection.updateOne(
    { _id: id, $expr: { $lte: [{ $ifNull: ["$expiresAt", new Date(0)] }, "$$NOW"] } },
    [{ $set: { token, expiresAt: { $add: ["$$NOW", ms] } } }]
  );
  return matchedCount === 1 ? { id, token, ms } : null;
};

const held = (lock) => ({
  _id: lock.id,
  token: lock.token,
  $expr: { $gt: ["$expiresAt", "$$NOW"] },
});

/** @returns false if the lock was lost: stop working */
const renew = async (lock) => {
  const { matchedCount } = await AdminLock.collection.updateOne(held(lock), [
    { $set: { expiresAt: { $add: ["$$NOW", lock.ms] } } },
  ]);
  return matchedCount === 1;
};

const release = async (lock) => {
  await AdminLock.collection.updateOne({ _id: lock.id, token: lock.token }, [
    { $set: { token: null, expiresAt: null } },
  ]);
};

module.exports = { lockAdmins, acquire, renew, release };
