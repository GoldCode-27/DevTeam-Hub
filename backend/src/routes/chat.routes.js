import { Router } from 'express';
import { authenticate } from '../middlewares/authMiddleware.js';
import * as chatController from '../controllers/chat.controller.js';

/**
 * Chat Routes (Developer 7)
 * Mounted at /api/chats in routes/index.js
 */
const router = Router();

// Every chat route requires a logged-in user (sets req.user).
router.use(authenticate);

// T40: List the chats the current user belongs to (sidebar + unread badges)
router.get('/', chatController.listChats);

// T41: Create a channel or a direct message
router.post('/', chatController.createChat);

// T42: Chat details (members, and optionally pins and files)
// GET /api/chats/:id?include=pins,files
router.get('/:id', chatController.getChatDetails);

// T43: Rename, add/remove members, mute, mark as read
router.patch('/:id', chatController.updateChat);

// T44: Message history, newest page first, older pages via before_id
// GET /api/chats/:id/messages?before_id=1200&limit=50
router.get('/:id/messages', chatController.listMessages);

export default router;