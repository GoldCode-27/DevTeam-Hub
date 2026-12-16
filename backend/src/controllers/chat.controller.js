import * as chatService from '../services/chat.service.js';
import { deleteLocalFile } from '../utils/storage.js';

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

/**
 * T43: PATCH /api/chats/:id
 * Body (send only what changes):
 *   { name, add_member_ids, remove_member_ids, is_muted, last_read_message_id }
 */
export const updateChat = async (req, res, next) => {
  try {
    const result = await chatService.updateChat(req.user, req.params.id, req.body);
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

/**
 * T44: GET /api/chats/:id/messages?before_id=1200&limit=50
 * Returns { messages, has_more }. Without before_id the newest page is
 * returned; the client scrolls up by sending the smallest id it has.
 */
export const listMessages = async (req, res, next) => {
  try {
    const page = await chatService.listMessages(req.user, req.params.id, req.query);
    return res.status(200).json(page);
  } catch (error) {
    return next(error);
  }
};

/**
 * T45: POST /api/chats/:id/messages
 * JSON { content } or multipart/form-data with `content` and `file`.
 * 201 with the new message. If anything fails after the file was saved,
 * the file is removed so no orphan files stay on disk.
 */
export const sendMessage = async (req, res, next) => {
  try {
    const message = await chatService.sendMessage(req.user, req.params.id, {
      content: req.body?.content,
      file: req.file,
    });
    return res.status(201).json(message);
  } catch (error) {
    await deleteLocalFile(req.file?.path);
    return next(error);
  }
};

/**
 * T46: PATCH /api/chats/:id/messages/:mid
 * Body (send only what changes): { content, pinned, reaction: { emoji, op } }
 * Returns the updated message.
 */
export const updateMessage = async (req, res, next) => {
  try {
    const message = await chatService.updateMessage(
      req.user,
      req.params.id,
      req.params.mid,
      req.body,
    );
    return res.status(200).json(message);
  } catch (error) {
    return next(error);
  }
};

/**
 * T47: DELETE /api/chats/:id/messages/:mid
 * 204 No Content. The message stays in the thread as a deleted row.
 */
export const deleteMessage = async (req, res, next) => {
  try {
    await chatService.deleteMessage(req.user, req.params.id, req.params.mid);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
};