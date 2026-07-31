const adminService = require("../services/admin.service");
const taskService = require("../services/task.service");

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
}

module.exports = new AdminController();