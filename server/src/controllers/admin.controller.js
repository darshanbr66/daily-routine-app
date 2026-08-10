const adminService = require("../services/admin.service");
const taskService = require("../services/task.service");
const habitService = require("../services/habit.service");
const goalService = require("../services/goal.service");
const eventService = require("../services/event.service");
const noteService = require("../services/note.service");
const routineService = require("../services/routine.service");

class AdminController {
  async getUsers(req, res, next) {
    try {
      const users =
        await adminService.getUsers();

      return res.status(200).json({
        success: true,
        data: users,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserById(req, res, next) {
    try {
      const user =
        await adminService.getUserById(
          req.params.id
        );

      return res.status(200).json({
        success: true,
        data: user,
      });
    } catch (error) {
      next(error);
    }
  }

  async getDashboardStats(req, res, next) {
    try {
        const stats =
        await adminService.getDashboardStats();

        return res.status(200).json({
        success: true,
        data: stats,
        });
    } catch (error) {
        next(error);
    }
  }

  async getUserTasks(req, res, next) {
    try {
      const {
        search = "",
        status = "",
        priority = "",
        sort = "newest",
      } = req.query;

      const tasks = await taskService.getUserTasks(
        req.params.id,
        search,
        status,
        priority,
        sort
      );

      return res.status(200).json({
        success: true,
        count: tasks.length,
        data: tasks,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserHabits(req, res, next) {
    try {
      const habits = await habitService.getUserHabits(
        req.params.id
      );

      return res.status(200).json({
        success: true,
        count: habits.length,
        data: habits,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserGoals(req, res, next) {
    try {
      const goals = await goalService.getUserGoals(
        req.params.id
      );

      return res.status(200).json({
        success: true,
        count: goals.length,
        data: goals,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserEvents(req, res, next) {
    try {
      const {
        search = "",
        type = "",
        startDate = "",
        endDate = "",
        sort = "date",
      } = req.query;

      const events = await eventService.getUserEvents(
        req.params.id,
        {
          search,
          type,
          startDate,
          endDate,
          sort,
        }
      );

      return res.status(200).json({
        success: true,
        count: events.length,
        data: events,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserNotes(req, res, next) {
    try {
      const {
        search = "",
        category = "",
        isPinned = "",
      } = req.query;

      const notes =
        await noteService.getUserNotesService(
          req.params.id,
          {
            search,
            category,
            isPinned,
          }
        );

      return res.status(200).json({
        success: true,
        count: notes.length,
        data: notes,
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserRoutines(req, res, next) {
    try {
      const {
        search = "",
        timeOfDay = "",
        isActive = "",
      } = req.query;

      const routines =
        await routineService.getUserRoutinesService(
          req.params.id,
          {
            search,
            timeOfDay,
            isActive,
          }
        );

      return res.status(200).json({
        success: true,
        count: routines.length,
        data: routines,
      });
    } catch (error) {
      next(error);
    }
  }

}

module.exports = new AdminController();