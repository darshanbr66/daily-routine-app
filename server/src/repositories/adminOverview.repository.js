const Event = require("../models/Event");
const Goal = require("../models/Goal");
const Habit = require("../models/Habit");
const Note = require("../models/Note");
const Routine = require("../models/Routine");
const Task = require("../models/Task");
const UserSession = require("../models/UserSession");

/** How much a user has in each module. `today`: midnight of today's date. */
const countContent = async (user, today) => {
  const task = { user, isDeleted: false };
  const goal = { user, isArchived: false };
  const [tasks, completedTasks, habits, goals, completedGoals, events, upcomingEvents, notes, routines, activeRoutines] =
    await Promise.all([
      Task.countDocuments(task),
      Task.countDocuments({ ...task, status: "completed" }),
      Habit.countDocuments({ user, isArchived: false }),
      Goal.countDocuments(goal),
      Goal.countDocuments({ ...goal, status: "completed" }),
      Event.countDocuments({ user }),
      Event.countDocuments({ user, date: { $gte: today } }),
      Note.countDocuments({ user }),
      Routine.countDocuments({ user }),
      Routine.countDocuments({ user, isActive: true }),
    ]);
  return {
    tasks: { total: tasks, completed: completedTasks },
    habits: { total: habits },
    goals: { total: goals, completed: completedGoals },
    events: { total: events, upcoming: upcomingEvents },
    notes: { total: notes },
    routines: { total: routines, active: activeRoutines },
  };
};

/** The latest sign-in or refresh, also of sessions that ended since. */
const lastSessionUse = async (user) => {
  const latest = (field) =>
    UserSession.findOne({ user, [field]: { $ne: null } }).select(field).sort({ [field]: -1 }).lean();
  const [created, rotated] = await Promise.all([latest("createdAt"), latest("rotatedAt")]);
  const times = [created?.createdAt, rotated?.rotatedAt].filter(Boolean);
  return times.length > 0 ? new Date(Math.max(...times)) : null;
};

module.exports = { countContent, lastSessionUse };
