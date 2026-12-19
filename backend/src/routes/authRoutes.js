import express from 'express';
import {
  // registerHandler,
  googleAuthHandler,
  loginHandler,
  logoutHandler,
  refreshHandler
} from '../controllers/authController.js';
import { authenticate, requirePermission } from '../middlewares/authMiddleware.js';
import {
  loginRateLimiter,
  refreshRateLimiter
} from '../middlewares/rateLimitMiddleware.js';

const authRouter = express.Router();

/**
 * Developer 2: Authentication Module
 * Access JWT (Bearer) + rotating refresh token (httpOnly cookie)
 *
 * POST /api/auth/google
 * POST /api/auth/login
 * POST /api/auth/refresh
 * POST /api/auth/logout
 */

authRouter.post('/google', loginRateLimiter, googleAuthHandler);
authRouter.post('/login', loginRateLimiter, loginHandler);
authRouter.post('/refresh', refreshRateLimiter, refreshHandler);
authRouter.post('/logout', authenticate, logoutHandler);

export default authRouter; 
  