const express = require("express");

const adminController = require("../controllers/admin.controller");
const adminAnnouncementRoutes = require("./adminAnnouncement.routes");

const { authenticate } = require("../middleware/auth.middleware");
const authorize = require("../middleware/authorize.middleware");
const { adminWriteLimiter } = require("../middleware/adminRateLimit");

const router = express.Router();

router.use(authenticate);
router.use(authorize("admin"));
router.use((req, res, next) =>
  req.method === "GET" ? next() : adminWriteLimiter(req, res, next)
);

router.get("/dashboard", adminController.getDashboardStats);
router.get("/audit", adminController.getAuditLog);

router.get("/users", adminController.getUsers);
router.get("/users/:id", adminController.getUserById);
router.patch("/users/:id/status", adminController.changeStatus);
router.patch("/users/:id/role", adminController.changeRole);

router.get("/users/:id/sessions", adminController.getSessions);
router.delete("/users/:id/sessions", adminController.revokeSessions);
router.delete("/users/:id/sessions/:sessionId", adminController.revokeSession);

for (const kind of ["tasks", "habits", "goals", "events", "notes", "routines"]) {
  router.get(`/users/:id/${kind}`, adminController.getUserContent(kind));
}
router.get("/users/:id/overview", adminController.getUserOverview);
router.get("/users/:id/shares", adminController.getUserShares);
router.get("/users/:id/savings", adminController.getUserSavings);
router.get("/users/:id/savings/history", adminController.getUserSavingsHistory);
router.get("/users/:id/split", adminController.getUserSplit);
// POST: a page that is loaded ahead or cached can't open a note unrecorded
router.post("/users/:id/notes/:noteId/content", adminController.showNoteContent);

router.use("/announcements", adminAnnouncementRoutes);

module.exports = router;
