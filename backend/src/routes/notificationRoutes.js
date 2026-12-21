
import express from "express";
import { authenticate } from "../middlewares/authMiddleware.js";
import * as notificationController from "../controllers/notificationController.js";

const router = express.Router();

// GET /api/notifications
router.get("/notifications", authenticate, notificationController.getNotifications);
router.patch("/notifications", authenticate, notificationController.markNotifications);

export default router;
