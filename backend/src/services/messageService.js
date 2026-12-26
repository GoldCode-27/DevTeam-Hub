import db from "../config/db.js";
import AppError from "../utils/appError.js";

const { safeQuery } = db;

// Check if user is a member of the chat
const checkChatMembership = async (chatId, userId) => {
  const rows = await safeQuery(
    `SELECT c.id
     FROM chats c
     INNER JOIN chat_members cm ON cm.chat_id = c.id
     WHERE c.public_id = ? AND cm.user_id = ?
     LIMIT 1`,
    [chatId, userId]
  );

  if (rows.length === 0) {
    throw new AppError("You are not a member of this chat", 403, "NOT_CHAT_MEMBER");
  }

  return rows[0].id;
};

// Create a new message
export const createMessage = async ({ chatId, userId, content }) => {
  if (!chatId || !content || typeof content !== "string" || !content.trim()) {
    throw new AppError("Chat ID and message content are required", 400, "INVALID_MESSAGE");
  }

  const internalChatId = await checkChatMembership(chatId, userId);

  const result = await safeQuery(
    `INSERT INTO messages (chat_id, sender_id, content)
     VALUES (?, ?, ?)`,
    [internalChatId, userId, content.trim()]
  );

  const rows = await safeQuery(
    `SELECT m.id, m.chat_id, m.sender_id, m.content, m.created_at,
            u.public_id AS sender_public_id, u.username
     FROM messages m
     INNER JOIN users u ON u.id = m.sender_id
     WHERE m.id = ?
     LIMIT 1`,
    [result.insertId]
  );

  if (!rows.length) {
    throw new AppError("Message creation failed", 500, "MESSAGE_CREATE_FAILED");
  }

  return {
    id: rows[0].id,
    chat_id: chatId,
    sender: {
      id: rows[0].sender_public_id,
      username: rows[0].username
    },
    content: rows[0].content,
    created_at: rows[0].created_at
  };
};