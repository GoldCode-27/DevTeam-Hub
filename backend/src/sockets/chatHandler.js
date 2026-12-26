
import db from "../config/db.js";

const { safeQuery } = db;
const isValidPublicId = (id) =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

const isChatMember = async (chatPublicId, userId) => {
  const rows = await safeQuery(
    `SELECT c.id
     FROM chats c
     INNER JOIN chat_members cm ON cm.chat_id = c.id
     WHERE c.public_id = ? AND cm.user_id = ?
     LIMIT 1`,
    [chatPublicId, userId]
  );

  return rows.length > 0;
};

export const handleChat = (io, socket) => {
  const userId = socket.user.id;

  // Join a chat room
  socket.on("chat:join", async ({ chat_id } = {}) => {
    try {
      if (!isValidPublicId(chat_id)) {
        return socket.emit("chat:error", {
          message: "Invalid chat ID"
        });
      }

      const allowed = await isChatMember(chat_id, userId);

      if (!allowed) {
        return socket.emit("chat:error", {
          message: "You are not a member of this chat"
        });
      }

      socket.join(`chat:${chat_id}`);

      socket.emit("chat:joined", {
        chat_id
      });
    } catch (error) {
      console.error("Chat join error:", error);
      socket.emit("chat:error", {
        message: "Unable to join chat"
      });
    }
  });

  // Leave a chat room
  socket.on("chat:leave", async ({ chat_id } = {}) => {
    try {
      if (!isValidPublicId(chat_id)) {
        return socket.emit("chat:error", {
          message: "Invalid chat ID"
        });
      }

      const allowed = await isChatMember(chat_id, userId);

      if (!allowed) {
        return socket.emit("chat:error", {
          message: "You are not a member of this chat"
        });
      }

      socket.leave(`chat:${chat_id}`);

      socket.emit("chat:left", {
        chat_id
      });
    } catch (error) {
      console.error("Chat leave error:", error);
      socket.emit("chat:error", {
        message: "Unable to leave chat"
      });
    }
  });

  // Broadcast typing status to other chat members
  socket.on("chat:typing", async ({ chat_id, is_typing } = {}) => {
    try {
      if (
        !isValidPublicId(chat_id) ||
        typeof is_typing !== "boolean"
      ) {
        return;
      }

      const allowed = await isChatMember(chat_id, userId);

      if (!allowed) return;

      const room = `chat:${chat_id}`;

      if (!socket.rooms.has(room)) return;

      socket.to(room).emit("chat:typing", {
        chat_id,
        user: {
          id: socket.user.public_id,
          username: socket.user.username
        },
        is_typing
      });
    } catch (error) {
      console.error("Chat typing error:", error);
    }
  });
};
