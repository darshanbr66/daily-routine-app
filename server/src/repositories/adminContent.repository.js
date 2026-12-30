const mongoose = require("mongoose");

const Task = require("../models/Task");
const Habit = require("../models/Habit");
const Goal = require("../models/Goal");
const Event = require("../models/Event");
const Note = require("../models/Note");
const Routine = require("../models/Routine");

/**
 * What the Admin Portal reads of a user's content, page by page. Separate
 * from each module's own repository, so those stay as they are.
 */
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const contains = (term, fields) => {
  if (!term) return {};
  const pattern = new RegExp(escapeRegex(term), "i");
  return { $or: fields.map((field) => ({ [field]: pattern })) };
};

const only = (filters) =>
  Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== null));

const readPage = async (Model, query, sort, { page, limit }) => {
  const [items, total] = await Promise.all([
    Model.find(query)
      // _id last, so equal values keep one order across pages
      .sort({ ...sort, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Model.countDocuments(query),
  ]);
  return { items, total };
};

const TASK_SORTS = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  dueDate: { dueDate: 1 },
  priority: { priority: -1 },
  title: { title: 1 },
};

const tasks = async (user, options) => {
  const all = { user, isDeleted: false };
  const [result, count, completed] = await Promise.all([
    readPage(
      Task,
      {
        ...all,
        ...only({ status: options.status, priority: options.priority }),
        ...contains(options.search, ["title", "description"]),
      },
      TASK_SORTS[options.sort],
      options
    ),
    Task.countDocuments(all),
    Task.countDocuments({ ...all, status: "completed" }),
  ]);
  return { ...result, summary: { total: count, completed, pending: count - completed } };
};

/** With what the completed days add up to, not every single day. */
const habits = async (user, { page, limit }) => {
  const query = { user: new mongoose.Types.ObjectId(user), isArchived: false };
  const [items, total] = await Promise.all([
    Habit.aggregate([
      { $match: query },
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $set: {
          completions: { $size: { $ifNull: ["$completedDates", []] } },
          lastCompletedAt: { $max: "$completedDates" },
        },
      },
      { $unset: "completedDates" },
    ]),
    Habit.countDocuments(query),
  ]);
  return { items, total };
};

const goals = (user, options) =>
  readPage(Goal, { user, isArchived: false }, { createdAt: -1 }, options);

const EVENT_SORTS = {
  date: { date: 1, startTime: 1 },
  latest: { date: -1, startTime: -1 },
  title: { title: 1 },
  priority: { priority: -1 },
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
};

const events = (user, options) =>
  readPage(
    Event,
    {
      user,
      ...only({ type: options.type }),
      ...(options.from || options.to || options.before
        ? {
            date: {
              ...(options.from ? { $gte: options.from } : {}),
              ...(options.to ? { $lte: options.to } : {}),
              ...(options.before ? { $lt: options.before } : {}),
            },
          }
        : {}),
      ...contains(options.search, ["title", "description"]),
    },
    EVENT_SORTS[options.sort],
    options
  );

const routines = (user, options) =>
  readPage(
    Routine,
    {
      user,
      ...only({ timeOfDay: options.timeOfDay, isActive: options.isActive }),
      ...contains(options.search, ["name", "description"]),
    },
    { isActive: -1, updatedAt: -1 },
    options
  );

/** Never the text or file names: they don't leave the database here. */
const notes = async (user, { page, limit, search, category, isPinned }) => {
  const query = {
    user: new mongoose.Types.ObjectId(user),
    ...only({ category, isPinned }),
    ...contains(search, ["title"]),
  };
  const [items, total] = await Promise.all([
    Note.aggregate([
      { $match: query },
      { $sort: { isPinned: -1, updatedAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $project: {
          title: 1,
          category: 1,
          color: 1,
          isPinned: 1,
          createdAt: 1,
          updatedAt: 1,
          attachmentCount: { $size: { $ifNull: ["$attachments", []] } },
        },
      },
    ]),
    Note.countDocuments(query),
  ]);
  return { items, total };
};

const noteContent = (user, noteId) =>
  Note.findOne({ _id: noteId, user }).select("content").lean();

module.exports = {
  lists: { tasks, habits, goals, events, notes, routines },
  noteContent,
  escapeRegex,
};
