import * as chatService from '../services/chat.service.js';

/**
 * Chat Controller (Developer 7)
 * Thin layer: reads the request, calls the service, sends the response.
 * All business rules and SQL live in chat.service.js.
 */

/**
 * T40: GET /api/chats
 * Returns every chat the authenticated user is a member of.
 */
export const listChats = async (req, res, next) => {
  try {
    const chats = await chatService.listChatsForUser(req.user.id);
    return res.status(200).json({ chats });
  } catch (error) {
    return next(error);
  }
};