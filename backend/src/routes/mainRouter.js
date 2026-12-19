import express from 'express';
import authRouter from './authRoutes.js';
import userRouter from './userRoutes.js';
import adminRouter from './adminRoutes.js';
import activityRouter from './activityRoutes.js';
import dashboardRouter from './dashboardRoutes.js';
import fileRouter from './fileRoutes.js';
import publicRouter from './publicRoutes.js';
import resourceRouter from './resourceRoutes.js';
import installRouter from './installRoutes.js';
import discussionRouter from './discussionRoutes.js';
import commentRouter from './commentRoutes.js';

import notificationRouter from "./notificationRoutes.js";
const router = express.Router();

router.use('/auth', authRouter);
router.use('/users', userRouter);
router.use('/admin', adminRouter);
router.use('/', activityRouter);
router.use('/', dashboardRouter);
router.use('/', publicRouter);
router.use('/', resourceRouter);
router.use('/', discussionRouter);
router.use('/', commentRouter);
router.use('/files', fileRouter);
router.use('/install', installRouter);
router.use('/', fileRouter);
router.use('/', installRouter);
router.use("/", notificationRouter);

export default router;