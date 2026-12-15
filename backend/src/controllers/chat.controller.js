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

/**
 * T41: POST /api/chats
 * Body: { name, type, member_ids }
 * 201 when a new chat is created.
 * 200 when the direct message already existed (DMs are never duplicated).
 */
export const createChat = async (req, res, next) => {
  try {
    const { publicId, created } = await chatService.createChat(req.user, req.body);
    return res.status(created ? 201 : 200).json({ public_id: publicId });
  } catch (error) {
    return next(error);
  }
};

/**
 * T42: GET /api/chats/:id?include=pins,files
 * Returns the chat header and members. `pins` and `files` are added only
 * when requested through the include query parameter.
 */
export const getChatDetails = async (req, res, next) => {
  try {
    const chat = await chatService.getChatDetails(
      req.user,
      req.params.id,
      req.query.include,
    );
    return res.status(200).json(chat);
  } catch (error) {
    return next(error);
  }
};