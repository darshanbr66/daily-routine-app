const express = require("express");

const adminController = require("../controllers/admin.controller");

const { authenticate, } = require("../middleware/auth.middleware");
const authorize = require("../middleware/authorize.middleware");

const router = express.Router();

router.use(authenticate);
router.use(authorize("admin"));

router.get(
  "/dashboard",
  adminController.getDashboardStats
);

router.get(
  "/users",
  adminController.getUsers
);

router.get(
  "/users/:id",
  adminController.getUserById
);

router.get(
  "/users/:id/tasks",
  adminController.getUserTasks
);

router.get(
  "/users/:id/habits",
  adminController.getUserHabits
);

router.get(
  "/users/:id/goals",
  adminController.getUserGoals
);

router.get(
  "/users/:id/events",
  adminController.getUserEvents
);

router.get(
  "/users/:id/notes",
  adminController.getUserNotes
);

router.get(
  "/users/:id/routines",
  adminController.getUserRoutines
);

module.exports = router;