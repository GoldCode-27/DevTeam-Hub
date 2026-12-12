import { Router } from "express";
import authenticate from "../middlewares/authMiddleware.js";
import {
  createComment,
  deleteComment,
  editComment,
} from "../controllers/commentController.js";

const router = Router();
 
router.post("/comments", authenticate, createComment);
router.patch("/comments/:id", authenticate, editComment);
router.delete("/comments/:id", authenticate, deleteComment);

export default router;