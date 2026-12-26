import express from "express";
import { authenticate } from "../middlewares/authMiddleware.js";
import * as messageController from "../controllers/messageController.js";

const router = express.Router();

// POST /api/messages
router.post("/messages", authenticate, messageController.createMessage);

export default router;