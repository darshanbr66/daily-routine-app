const express = require("express");

const router = express.Router();

const authRoutes = require("./auth.routes");
const userRoutes = require("./user.routes");
const taskRoutes = require("./task.routes");
const dashboardRoutes = require("./dashboard.routes");
const habitRoutes = require("./habit.routes");
const goalRoutes = require("./goal.routes");
const eventRoutes = require("./event.routes");
const noteRoutes = require("./note.routes");
const routineRoutes = require("./routine.routes");
const adminRoutes = require("./admin.routes");
const shareRoutes = require("./share.routes");
const savingsRoutes = require("./savings.routes");
const splitRoutes = require("./split.routes");
const emailPreferenceRoutes = require("./emailPreference.routes");
const announcementPublicRoutes = require("./announcementPublic.routes");
const { isSplitEnabled } = require("../utils/split/flags");

// Health Check
router.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "API Healthy",
  });
});

// Routes
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/tasks", taskRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/habits", habitRoutes);
router.use("/goals", goalRoutes);
router.use("/events", eventRoutes);
router.use("/notes", noteRoutes);
router.use("/routines", routineRoutes);
router.use("/admin", adminRoutes);
router.use("/shares", shareRoutes);
router.use("/savings", savingsRoutes);
router.use("/email-preferences", emailPreferenceRoutes);
router.use("/announcements", announcementPublicRoutes);

// Split & Settle: behind SPLIT_SETTLE_ENABLED (checked per request; off → 404)
router.use("/split", (req, res, next) => (isSplitEnabled() ? splitRoutes(req, res, next) : next()));

module.exports = router;