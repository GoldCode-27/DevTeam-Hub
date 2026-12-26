
import { verifyAccessToken } from "../utils/tokenUtils.js";
import { loadUserForAccessToken } from "../services/authService.js";

export const socketAuthMiddleware = async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication token required"));
    }

    const payload = verifyAccessToken(token);

    if (!payload?.uid) {
      return next(new Error("Invalid token payload"));
    }

    const user = await loadUserForAccessToken(payload.uid);

    socket.user = user;

    next();
  } catch (error) {
    next(new Error("Invalid or expired access token"));
  }
};
