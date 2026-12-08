import crypto from "node:crypto";
import db from "../config/db.js";

const { pool } = db;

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
