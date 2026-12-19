import db from "../config/db.js";
import AppError from "../utils/appError.js";

const { pool } = db;

const findMentionedUsers = async (connection, content) => {
  const usernames = [
    ...new Set(
      [...content.matchAll(/(?:^|[^\w@])@([A-Za-z0-9._-]{1,50})/g)].map(
        (match) => match[1].toLowerCase(),
      ),
    ),
  ];
  if (usernames.length === 0) return [];

  const [users] = await connection.query(
    "SELECT id FROM users WHERE username IN (?)",
    [usernames],
  );
  return users.map((user) => user.id);
};

const toCommentDto = (row, type) => ({
  id: Number(row.id),
  type,
  parent_id: row.parent_id === null ? null : Number(row.parent_id),
  author: {
    public_id: row.author_public_id,
    username: row.author_username,
    first_name: row.author_first_name,
    last_name: row.author_last_name,
    avatar_url: row.author_avatar_url,
  },
  content: row.content,
  is_edited: Boolean(row.is_edited),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

export const createComment = async ({
  type,
  target,
  content,
  parentId,
  authorId,
}) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    let commentId;
    let notificationTitle;
    let activityEntityRef;
    if (type === "discussion") {
      const [discussions] = await connection.query(
        `SELECT id, is_locked
           FROM discussions
          WHERE public_id = ?
          FOR UPDATE`,
        [target],
      );
      if (discussions.length === 0) {
        throw new AppError("Discussion not found", 404, "NOT_FOUND");
      }
      if (discussions[0].is_locked) {
        throw new AppError("Discussion is locked", 423, "LOCKED");
      }

      if (parentId !== null) {
        const [parents] = await connection.query(
          "SELECT id FROM comments WHERE id = ? AND discussion_id = ?",
          [parentId, discussions[0].id],
        );
        if (parents.length === 0) {
          throw new AppError(
            "Parent comment must belong to this discussion",
            422,
            "VALIDATION_ERROR",
            [{ field: "parent_id", message: "Not a comment in this discussion" }],
          );
        }
      }

      const [result] = await connection.query(
        `INSERT INTO comments (discussion_id, author_id, parent_id, content)
         VALUES (?, ?, ?, ?)`,
        [discussions[0].id, authorId, parentId, content],
      );
      commentId = result.insertId;
      notificationTitle = "Mentioned in a discussion";
      activityEntityRef = target;
    } else {
      if (parentId !== null) {
        throw new AppError(
          "Task comments cannot have a parent",
          422,
          "VALIDATION_ERROR",
          [{ field: "parent_id", message: "Task comments are not threaded" }],
        );
      }

      const [tasks] = await connection.query(
        "SELECT id, task_code FROM tasks WHERE task_code = ? FOR UPDATE",
        [target],
      );
      if (tasks.length === 0) {
        throw new AppError("Task not found", 404, "NOT_FOUND");
      }

      const [result] = await connection.query(
        `INSERT INTO task_comments (task_id, author_id, content)
         VALUES (?, ?, ?)`,
        [tasks[0].id, authorId, content],
      );
      commentId = result.insertId;
      notificationTitle = "Mentioned in a task comment";
      activityEntityRef = tasks[0].task_code;
      await connection.query(
        `INSERT INTO activity_log (actor_id, type, entity_type, entity_ref, summary)
         VALUES (?, 'TASK_COMMENTED', 'TASK', ?, ?)`,
        [authorId, activityEntityRef, `commented on task ${activityEntityRef}`],
      );
    }

    const mentionedUserIds = await findMentionedUsers(connection, content);
    if (mentionedUserIds.length > 0) {
      const [authors] = await connection.query(
        "SELECT username FROM users WHERE id = ?",
        [authorId],
      );
      const notificationBody = `${authors[0].username} mentioned you: ${[...content]
        .slice(0, 400)
        .join("")}`;
      await connection.query(
        `INSERT INTO notifications (recipient_id, actor_id, type, title, body)
         VALUES ?`,
        [
          mentionedUserIds.map((recipientId) => [
            recipientId,
            authorId,
            "CHAT_MENTION",
            notificationTitle,
            notificationBody,
          ]),
        ],
      );
    }

    const commentTable = type === "discussion" ? "comments" : "task_comments";
    const [commentRows] = await connection.query(
      `SELECT c.id, ${type === "discussion" ? "c.parent_id" : "NULL AS parent_id"},
              c.content, c.is_edited, c.created_at, c.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url
         FROM ${commentTable} c
         INNER JOIN users u ON u.id = c.author_id
        WHERE c.id = ?`,
      [commentId],
    );
    if (commentRows.length !== 1) {
      throw new Error("Created comment could not be retrieved");
    }

    await connection.commit();
    return toCommentDto(commentRows[0], type);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const editComment = async ({ commentId, type, content, authorId }) => {
  const table = type === "discussion" ? "comments" : "task_comments";
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [comments] = await connection.query(
      `SELECT id, author_id FROM ${table} WHERE id = ? FOR UPDATE`,
      [commentId],
    );
    if (comments.length === 0) {
      throw new AppError("Comment not found", 404, "NOT_FOUND");
    }
    if (String(comments[0].author_id) !== String(authorId)) {
      throw new AppError(
        "Only the comment author can edit it",
        403,
        "FORBIDDEN",
      );
    }

    await connection.query(
      `UPDATE ${table} SET content = ?, is_edited = TRUE WHERE id = ?`,
      [content, commentId],
    );
    const [updatedComments] = await connection.query(
      `SELECT id, content, is_edited, updated_at
         FROM ${table}
        WHERE id = ?`,
      [commentId],
    );
    await connection.commit();

    const comment = updatedComments[0];
    return {
      id: Number(comment.id),
      type,
      content: comment.content,
      is_edited: Boolean(comment.is_edited),
      updated_at: comment.updated_at,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const deleteComment = async ({ commentId, type, user }) => {
  const table = type === "discussion" ? "comments" : "task_comments";
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [comments] = await connection.query(
      `SELECT id, author_id FROM ${table} WHERE id = ? FOR UPDATE`,
      [commentId],
    );
    if (comments.length === 0) {
      throw new AppError("Comment not found", 404, "NOT_FOUND");
    }

    const isAuthor = String(comments[0].author_id) === String(user?.id);
    const isModerator = user?.permissions?.includes("discussion:moderate");
    if (!isAuthor && !isModerator) {
      throw new AppError(
        "Only the comment author or a moderator can delete it",
        403,
        "FORBIDDEN",
      );
    }

    await connection.query(`DELETE FROM ${table} WHERE id = ?`, [commentId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
