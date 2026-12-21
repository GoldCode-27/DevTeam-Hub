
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

/**
 * Mark notifications as read and/or sound alert played.
 * Only updates notifications belonging to the authenticated user.
 */
export const markUserNotifications = async ({
  userId,
  ids = [],
  all = false,
  is_read = true,
  sound_alert_played = true
}) => {
  const updates = [];
  const values = [];

  if (typeof is_read === "boolean") {
    updates.push("is_read = ?");
    values.push(is_read);

    updates.push("read_at = ?");
    values.push(is_read ? new Date() : null);
  }

  if (typeof sound_alert_played === "boolean") {
    updates.push("sound_alert_played = ?");
    values.push(sound_alert_played);
  }

  if (updates.length === 0) {
    throw new Error("No notification fields provided to update");
  }

  let sql = `UPDATE notifications SET ${updates.join(", ")} WHERE recipient_id = ?`;
  values.push(userId);

  if (!all) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error("Provide notification IDs or set all to true");
    }

    sql += ` AND id IN (${ids.map(() => "?").join(", ")})`;
    values.push(...ids);
  }

  const result = await safeQuery(sql, values);

  const countRows = await safeQuery(
    `SELECT COUNT(*) AS unread_count
     FROM notifications
     WHERE recipient_id = ? AND is_read = FALSE`,
    [userId]
  );

  return {
    updated: result.affectedRows,
    unread_count: Number(countRows[0].unread_count)
  };
};