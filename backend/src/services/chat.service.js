import db from '../config/db.js';

/**
 * Chat Service (Developer 7)
 * Business logic and database access for the Chat module.
 *
 * db.js exports { pool, safeQuery }. safeQuery(sql, params) runs a prepared
 * statement and returns the rows (SELECT) or the result header (INSERT/UPDATE).
 */
const { safeQuery } = db;

/**
 * T40 query.
 *  - Only chats the user is a member of (chat_members JOIN chats).
 *  - member_count: number of members in the chat.
 *  - unread_count: messages newer than the user's last_read_message_id,
 *    ignoring deleted messages and the user's own messages.
 *  - Channels first (PUBLIC, PRIVATE), then direct messages, then by name.
 * Params: [userId, userId]
 */
const LIST_USER_CHATS_SQL = `
  SELECT
    c.public_id,
    c.name,
    c.type,
    cm.is_muted,
    (SELECT COUNT(*)
       FROM chat_members m
      WHERE m.chat_id = c.id) AS member_count,
    (SELECT COUNT(*)
       FROM messages msg
      WHERE msg.chat_id = c.id
        AND msg.deleted_at IS NULL
        AND msg.sender_id <> ?

        -- COALESCE is a built-in SQL function that evaluates arguments from left to right
        -- and returns the first non-NULL value; here, if cm.last_read_message_id is NULL,
        -- it returns 0 so unread messages are counted from the beginning.


        AND msg.id > COALESCE(cm.last_read_message_id, 0)) AS unread_count
  FROM chat_members cm
  INNER JOIN chats c ON c.id = cm.chat_id
  WHERE cm.user_id = ?
  ORDER BY c.type ASC, c.name ASC
`;

/**
 * Maps a database row to the response shape defined in the API documentation.
 * Internal numeric ids are never exposed; only public_id.
 */
const toChatListItem = (row) => ({
  public_id: row.public_id,
  name: row.name,
  type: row.type,
  member_count: Number(row.member_count),
  unread_count: Number(row.unread_count),
  is_muted: Boolean(row.is_muted),
});

/**
 * T40: List chats for a user.
 * @param {number} userId - users.id of the authenticated user (req.user.id)
 * @returns {Promise<Array>} chats with member_count, unread_count, is_muted
 */
export const listChatsForUser = async (userId) => {
  const rows = await safeQuery(LIST_USER_CHATS_SQL, [userId, userId]);
  return rows.map(toChatListItem);
};