import express from 'express';
import authRouter from './authRoutes.js';
import userRouter from './userRoutes.js';
import adminRouter from './adminRoutes.js';
import activityRouter from './activityRoutes.js';
import dashboardRouter from './dashboardRoutes.js';
import publicRouter from './publicRoutes.js';
import resourceRouter from './resourceRoutes.js';
import notificationRouter from "./notificationRoutes.js";
import messageRoutes from './messageRoutes.js';
const router = express.Router();

router.use('/', authRouter);
router.use('/', userRouter);
router.use('/', adminRouter);
router.use('/', activityRouter);
router.use('/', dashboardRouter);
router.use('/', publicRouter);
router.use('/', resourceRouter);
router.use("/", notificationRouter);
router.use('/', messageRoutes);

export default router;