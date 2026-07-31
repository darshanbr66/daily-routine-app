const express = require("express");

const router = express.Router();

const {
  authenticate,
} = require("../middleware/auth.middleware");

const userController = require("../controllers/user.controller");

router.get(
  "/profile",
  authenticate,
  userController.getProfile
);

router.patch(
  "/profile",
  authenticate,
  userController.updateProfile
);

router.patch(
  "/change-password",
  authenticate,
  userController.changePassword
);


module.exports = router;