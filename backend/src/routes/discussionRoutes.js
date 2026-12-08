import { Router } from "express";
import authenticate from "../middlewares/authMiddleware.js";
import {
  createDiscussion,
  getDiscussion,
  listDiscussions,
  updateDiscussion,
} from "../controllers/discussionController.js";

const router = Router();

router.get("/discussions", authenticate, listDiscussions);
router.get("/discussions/:id", authenticate, getDiscussion);
router.post("/discussions", authenticate, createDiscussion);
router.patch("/discussions/:id", authenticate, updateDiscussion);

export default router;
