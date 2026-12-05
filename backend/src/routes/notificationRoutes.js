
import express from "express";
import { authenticate } from "../middlewares/authMiddleware.js";
import { getNotifications } from "../controllers/notificationController.js";

const router = express.Router();

// GET /api/notifications
router.get("/notifications", authenticate, getNotifications);

export default router;
