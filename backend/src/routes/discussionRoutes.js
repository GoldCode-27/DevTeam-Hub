import { Router } from "express";
import authenticate from "../middlewares/authMiddleware.js";
import {
  createDiscussion,
  deleteDiscussion,
  getDiscussion,
  listDiscussions,
  updateDiscussion,
} from "../controllers/discussionController.js";

const router = Router();

router.get("/discussions", authenticate, listDiscussions);
router.get("/discussions/:id", authenticate, getDiscussion);
router.post("/discussions", authenticate, createDiscussion);
router.patch("/discussions/:id", authenticate, updateDiscussion);
router.delete("/discussions/:id", authenticate, deleteDiscussion);

export default router;
