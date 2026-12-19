import crypto from "node:crypto";
import db from "../config/db.js";
import AppError from "../utils/appError.js";

const { pool } = db;

export const getDiscussion = async (publicId) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [updateResult] = await connection.query(
      "UPDATE discussions SET view_count = view_count + 1 WHERE public_id = ?",
      [publicId],
    );
    if (updateResult.affectedRows === 0) {
      throw new AppError("Discussion not found", 404, "NOT_FOUND");
    }

    const [discussionRows] = await connection.query(
      `SELECT d.id, d.public_id, d.title, d.content, d.is_pinned, d.is_locked,
              d.view_count, d.created_at, d.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url
         FROM discussions d
         INNER JOIN users u ON u.id = d.author_id
        WHERE d.public_id = ?`,
      [publicId],
    );
    const [commentRows] = await connection.query(
      `SELECT c.id, c.parent_id, c.content, c.is_edited, c.created_at, c.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url
         FROM comments c
         INNER JOIN users u ON u.id = c.author_id
        WHERE c.discussion_id = ?
        ORDER BY c.created_at ASC, c.id ASC`,
      [discussionRows[0].id],
    );
    await connection.commit();

    const discussion = discussionRows[0];
    const comments = commentRows.map((comment) => ({
      id: Number(comment.id),
      type: "discussion",
      parent_id:
        comment.parent_id === null ? null : Number(comment.parent_id),
      author: {
        public_id: comment.author_public_id,
        username: comment.author_username,
        first_name: comment.author_first_name,
        last_name: comment.author_last_name,
        avatar_url: comment.author_avatar_url,
      },
      content: comment.content,
      is_edited: Boolean(comment.is_edited),
      created_at: comment.created_at,
      updated_at: comment.updated_at,
    }));

    return {
      public_id: discussion.public_id,
      title: discussion.title,
      content: discussion.content,
      author: {
        public_id: discussion.author_public_id,
        username: discussion.author_username,
        first_name: discussion.author_first_name,
        last_name: discussion.author_last_name,
        avatar_url: discussion.author_avatar_url,
      },
      is_pinned: Boolean(discussion.is_pinned),
      is_locked: Boolean(discussion.is_locked),
      view_count: Number(discussion.view_count),
      comment_count: comments.length,
      comments,
      created_at: discussion.created_at,
      updated_at: discussion.updated_at,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const createDiscussion = async ({ title, content, authorId }) => {
  const publicId = crypto.randomUUID();
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO discussions (public_id, title, content, author_id)
       VALUES (?, ?, ?, ?)`,
      [publicId, title, content, authorId],
    );
    await connection.query(
      `INSERT INTO activity_log (actor_id, type, entity_type, entity_ref, summary)
       VALUES (?, 'DISCUSSION_CREATED', 'DISCUSSION', ?, ?)`,
      [authorId, publicId, "created a discussion"],
    );

    const [rows] = await connection.query(
      `SELECT d.public_id, d.title, d.content, d.is_pinned, d.is_locked,
              d.view_count, d.created_at, d.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url
         FROM discussions d
         INNER JOIN users u ON u.id = d.author_id
        WHERE d.id = ?`,
      [result.insertId],
    );

    if (rows.length !== 1) {
      throw new Error("Created discussion could not be retrieved");
    }

    await connection.commit();
    const row = rows[0];
    return {
      public_id: row.public_id,
      title: row.title,
      content: row.content,
      author: {
        public_id: row.author_public_id,
        username: row.author_username,
        first_name: row.author_first_name,
        last_name: row.author_last_name,
        avatar_url: row.author_avatar_url,
      },
      is_pinned: Boolean(row.is_pinned),
      is_locked: Boolean(row.is_locked),
      view_count: Number(row.view_count),
      comment_count: 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const listDiscussions = async ({ page, perPage }) => {
  const offset = (page - 1) * perPage;
  const [[countRows], [rows]] = await Promise.all([
    pool.query("SELECT COUNT(*) AS total FROM discussions"),
    pool.query(
      `SELECT d.public_id, d.title, d.is_pinned, d.is_locked, d.view_count,
              d.created_at, d.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url,
              (SELECT COUNT(*) FROM comments c WHERE c.discussion_id = d.id) AS comment_count
         FROM discussions d
         INNER JOIN users u ON u.id = d.author_id
        ORDER BY d.is_pinned DESC, d.created_at DESC
        LIMIT ? OFFSET ?`,
      [perPage, offset],
    ),
  ]);
  const total = Number(countRows[0].total);

  return {
    page,
    per_page: perPage,
    total,
    total_pages: Math.ceil(total / perPage),
    discussions: rows.map((row) => ({
      public_id: row.public_id,
      title: row.title,
      author: {
        public_id: row.author_public_id,
        username: row.author_username,
        first_name: row.author_first_name,
        last_name: row.author_last_name,
        avatar_url: row.author_avatar_url,
      },
      is_pinned: Boolean(row.is_pinned),
      is_locked: Boolean(row.is_locked),
      view_count: Number(row.view_count),
      comment_count: Number(row.comment_count),
      created_at: row.created_at,
      updated_at: row.updated_at,
    })),
  };
};

export const updateDiscussion = async (publicId, fields, user) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [discussionRows] = await connection.query(
      `SELECT id, author_id, is_locked, title, content, is_pinned
         FROM discussions
        WHERE public_id = ?
        FOR UPDATE`,
      [publicId],
    );
    if (discussionRows.length === 0) {
      throw new AppError("Discussion not found", 404, "NOT_FOUND");
    }

    const current = discussionRows[0];
    const isModerator = user?.permissions?.includes("discussion:moderate");
    const isAuthor = String(current.author_id) === String(user?.id);
    const editsContent =
      Object.hasOwn(fields, "title") || Object.hasOwn(fields, "content");
    const editsModeration =
      Object.hasOwn(fields, "is_pinned") || Object.hasOwn(fields, "is_locked");

    if (editsModeration && !isModerator) {
      throw new AppError(
        "Forbidden: discussion:moderate permission is required",
        403,
        "FORBIDDEN",
      );
    }
    if (editsContent && !isAuthor) {
      throw new AppError(
        "Only the discussion author can edit its title or content",
        403,
        "FORBIDDEN",
      );
    }
    if (editsContent && current.is_locked && !isModerator) {
      throw new AppError("Discussion is locked", 423, "LOCKED");
    }

    const changes = Object.entries(fields).filter(([field, value]) => {
      const currentValue =
        field === "is_pinned" || field === "is_locked"
          ? Boolean(current[field])
          : current[field];
      return value !== currentValue;
    });
    if (changes.length > 0) {
      const setClause = changes.map(([field]) => `${field} = ?`).join(", ");
      await connection.query(
        `UPDATE discussions SET ${setClause} WHERE id = ?`,
        [...changes.map(([, value]) => value), current.id],
      );
    }

    const [updatedRows] = await connection.query(
      `SELECT d.id, d.public_id, d.title, d.content, d.is_pinned, d.is_locked,
              d.view_count, d.created_at, d.updated_at,
              u.public_id AS author_public_id, u.username AS author_username,
              u.first_name AS author_first_name, u.last_name AS author_last_name,
              u.avatar_url AS author_avatar_url,
              (SELECT COUNT(*) FROM comments c WHERE c.discussion_id = d.id) AS comment_count
         FROM discussions d
         INNER JOIN users u ON u.id = d.author_id
        WHERE d.id = ?`,
      [current.id],
    );
    await connection.commit();

    const discussion = updatedRows[0];
    return {
      public_id: discussion.public_id,
      title: discussion.title,
      content: discussion.content,
      author: {
        public_id: discussion.author_public_id,
        username: discussion.author_username,
        first_name: discussion.author_first_name,
        last_name: discussion.author_last_name,
        avatar_url: discussion.author_avatar_url,
      },
      is_pinned: Boolean(discussion.is_pinned),
      is_locked: Boolean(discussion.is_locked),
      view_count: Number(discussion.view_count),
      comment_count: Number(discussion.comment_count),
      created_at: discussion.created_at,
      updated_at: discussion.updated_at,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const deleteDiscussion = async (publicId, user) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [rows] = await connection.query(
      `SELECT id, author_id
         FROM discussions
        WHERE public_id = ?
        FOR UPDATE`,
      [publicId],
    );
    if (rows.length === 0) {
      throw new AppError("Discussion not found", 404, "NOT_FOUND");
    }

    const discussion = rows[0];
    const isAuthor = String(discussion.author_id) === String(user?.id);
    const isModerator = user?.permissions?.includes("discussion:moderate");
    if (!isAuthor && !isModerator) {
      throw new AppError(
        "Only the discussion author or a moderator can delete it",
        403,
        "FORBIDDEN",
      );
    }

    await connection.query("DELETE FROM discussions WHERE id = ?", [
      discussion.id,
    ]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
