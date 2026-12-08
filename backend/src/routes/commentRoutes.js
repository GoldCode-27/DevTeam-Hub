import { Router } from "express";
import authenticate from "../middlewares/authMiddleware.js";
import { createComment } from "../controllers/commentController.js";

const router = Router();

router.post("/comments", authenticate, createComment);

export default router;
