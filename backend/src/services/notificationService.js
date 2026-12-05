
import db from "../config/db.js";

const { safeQuery } = db;

/**
 * Get notifications for the authenticated user.
 * @param {number} userId - Internal users.id
 * @param {boolean|null} isRead - Optional read-status filter
 */
export const getUserNotifications = async (userId, isRead = null) => {
  let sql = `
    SELECT
      n.id,
      n.type,
      n.title,
      n.body,
      n.action_url,
      n.is_read,
      n.sound_alert_played,
      n.created_at,
      CASE
        WHEN actor.id IS NULL THEN NULL
        ELSE JSON_OBJECT(
          'id', actor.public_id,
          'first_name', actor.first_name,
          'last_name', actor.last_name,
          'avatar_url', actor.avatar_url
        )
      END AS actor
    FROM notifications n
    LEFT JOIN users actor ON actor.id = n.actor_id
    WHERE n.recipient_id = ?
  `;

  const params = [userId];

  if (isRead !== null) {
    sql += " AND n.is_read = ?";
    params.push(isRead);
  }

  sql += " ORDER BY n.created_at DESC";

  const notifications = await safeQuery(sql, params);

  const countRows = await safeQuery(
    `SELECT COUNT(*) AS unread_count
     FROM notifications
     WHERE recipient_id = ? AND is_read = FALSE`,
    [userId]
  );

  return {
    unread_count: Number(countRows[0].unread_count),
    notifications
  };
};
