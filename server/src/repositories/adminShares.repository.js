const mongoose = require("mongoose");

const Note = require("../models/Note");
const NoteShareLink = require("../models/NoteShareLink");
const Share = require("../models/Share");
const User = require("../models/User");
const { escapeRegex } = require("./adminContent.repository");

/**
 * What the Admin Portal reads about shared notes: who, how and until when.
 * Links are never read, not even in part: whoever has one can open the
 * note's text without the audit log knowing.
 */
const id = (value) => new mongoose.Types.ObjectId(String(value));

/** Both kinds of sharing in one form. `kind`: link (anyone) or people. */
const SHARE_FIELDS = {
  note: 1,
  owner: 1,
  kind: { $cond: [{ $eq: ["$access", "restricted"] }, "people", "link"] },
  permission: { $ifNull: ["$permission", "view"] },
  includeAttachments: { $ne: ["$includeAttachments", false] },
  recipients: { $ifNull: ["$recipients", []] },
  expiresAt: 1,
  views: { $ifNull: ["$views", 0] },
  lastViewedAt: 1,
  endedAt: { $literal: null },
  createdAt: 1,
};
const LINK_FIELDS = {
  note: 1,
  owner: 1,
  kind: { $literal: "link" },
  permission: 1,
  includeAttachments: 1,
  recipients: { $literal: [] },
  expiresAt: 1,
  views: "$opens",
  lastViewedAt: "$lastOpenedAt",
  endedAt: { $cond: [{ $eq: ["$status", "revoked"] }, "$revokedAt", null] },
  revoked: { $eq: ["$status", "revoked"] },
  createdAt: 1,
};

const receivedBy = ({ _id, email }) => ({
  $or: [
    { "recipients.user": id(_id) },
    ...(email ? [{ "recipients.email": email.toLowerCase() }] : []),
  ],
  owner: { $ne: id(_id) },
});

/** Everything the user shared, or everything shared with them. */
const source = (user, direction) =>
  direction === "received"
    ? [{ $match: receivedBy(user) }, { $project: SHARE_FIELDS }]
    : [
        { $match: { owner: id(user._id) } },
        { $project: SHARE_FIELDS },
        {
          $unionWith: {
            coll: NoteShareLink.collection.name,
            pipeline: [{ $match: { owner: id(user._id) } }, { $project: LINK_FIELDS }],
          },
        },
      ];

const pipeline = (user, { direction, state = null, search = "" }, now) => [
  ...source(user, direction),
  {
    $set: {
      state: {
        $switch: {
          branches: [
            { case: { $eq: ["$revoked", true] }, then: "stopped" },
            {
              case: { $and: [{ $ne: [{ $ifNull: ["$expiresAt", null] }, null] }, { $lte: ["$expiresAt", now] }] },
              then: "expired",
            },
          ],
          default: "active",
        },
      },
    },
  },
  ...(state ? [{ $match: { state } }] : []),
  {
    $lookup: {
      from: Note.collection.name,
      localField: "note",
      foreignField: "_id",
      pipeline: [{ $project: { title: 1 } }],
      as: "note",
    },
  },
  // A deleted note is no longer shared
  { $unwind: "$note" },
  ...(search ? [{ $match: { "note.title": new RegExp(escapeRegex(search), "i") } }] : []),
];

const listShares = async (user, { page, limit, ...filters }, now = new Date()) => {
  const steps = pipeline(user, filters, now);
  const [items, [count]] = await Promise.all([
    Share.aggregate([
      ...steps,
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ]),
    Share.aggregate([...steps, { $count: "total" }]),
  ]);
  return { items, total: count?.total ?? 0 };
};

const countActiveShares = async (user, direction, now = new Date()) => {
  const [count] = await Share.aggregate([
    ...pipeline(user, { direction, state: "active" }, now),
    { $count: "total" },
  ]);
  return count?.total ?? 0;
};

const getPeople = (userIds) =>
  User.find({ _id: { $in: userIds } }).select("firstName lastName email").lean();

/** Which of these notes someone else can open now. */
const sharedNoteIds = async (noteIds, now = new Date()) => {
  const open = { note: { $in: noteIds }, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] };
  const [shares, links] = await Promise.all([
    Share.find(open).select("note").lean(),
    NoteShareLink.find({ ...open, status: "active" }).select("note").lean(),
  ]);
  return new Set([...shares, ...links].map(({ note }) => String(note)));
};

module.exports = { listShares, countActiveShares, getPeople, sharedNoteIds };
