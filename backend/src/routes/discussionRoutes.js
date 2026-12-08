import { Router } from "express";
import authenticate from "../middlewares/authMiddleware.js";
import { listDiscussions } from "../controllers/discussionController.js";

const router = Router();

router.get("/discussions", authenticate, listDiscussions);

export default router;
