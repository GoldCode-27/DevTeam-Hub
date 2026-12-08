import db from "../config/db.js";

const { pool } = db;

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
