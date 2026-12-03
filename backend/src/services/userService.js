/**
 * @file userService.js
 * @description Enterprise-grade domain services for Users & Admin Module (Tasks T12 - T18).
 * Optimized with parallel execution (Promise.all), pure named exports, and transaction resilience.
 */

import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import db from '../config/db.js';
import AppError from '../utils/appError.js';
import { getPagination } from '../utils/pagination.js';
import { sendWelcomeEmail } from '../utils/emailService.js';

const pool = db.pool;

// ===========================================================================
// Domain Helpers & Data Mappers
// ===========================================================================

export const computePresence = (lastActiveAt) => {
  if (!lastActiveAt) return 'offline';
  const diffInMinutes = (new Date() - new Date(lastActiveAt)) / (1000 * 60);
  if (diffInMinutes <= 2) return 'online';
  if (diffInMinutes <= 15) return 'away';
  return 'offline';
};

function parseSocialLinks(raw) {
  if (!raw) return { github: '', linkedin: '', x: '' };
  try {
    return typeof raw === 'object' ? raw : JSON.parse(raw);
  } catch {
    return { github: '', linkedin: '', x: '' };
  }
}

function toUserDto(row, { canAccessSensitive = false, skills = [], permissions = null, sessions = null } = {}) {
  const dto = {
    public_id: row.public_id,
    username: row.username,
    first_name: row.first_name,
    last_name: row.last_name,
    avatar_url: row.avatar_url,
    email: canAccessSensitive ? row.email : null,
    status: row.status,
    job_title: row.job_title,
    bio: row.bio,
    current_focus: row.current_focus,
    skills,
    social_links: parseSocialLinks(row.social_links),
    presence: computePresence(row.last_active_at)
  };
  if (permissions) dto.permissions = permissions;
  if (sessions) dto.sessions = sessions;
  return dto;
}

async function withTransaction(workUnit) {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; ; attempt++) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await workUnit(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback().catch(() => {});
      if (err.code === 'ER_LOCK_DEADLOCK' && attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 20 * attempt));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }
}

async function syncUserSkills(conn, userId, skills) {
  await conn.query('DELETE FROM user_skills WHERE user_id = ?', [userId]);
  const cleanSkills = skills.map((s) => String(s).trim()).filter(Boolean);
  if (cleanSkills.length > 0) {
    await conn.query('INSERT INTO user_skills (user_id, skill) VALUES ?', [cleanSkills.map((s) => [userId, s])]);
  }
}

async function syncUserPermissions(conn, userId, permissions, adminUserId) {
  const uniquePermissions = [...new Set(permissions.map((p) => String(p).trim()).filter(Boolean))];
  let validPermIds = [];

  if (uniquePermissions.length > 0) {
    const [permRows] = await conn.query('SELECT id, slug FROM permissions WHERE slug IN (?)', [uniquePermissions]);
    if (permRows.length !== uniquePermissions.length) {
      const found = permRows.map((p) => p.slug);
      const invalid = uniquePermissions.filter((s) => !found.includes(s));
      throw new AppError(`Invalid permission slug(s): ${invalid.join(', ')}`, 400, 'VALIDATION_ERROR');
    }
    validPermIds = permRows.map((p) => p.id);
  }

  await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [userId]);

  if (validPermIds.length > 0) {
    await conn.query(
      'INSERT INTO user_permissions (user_id, permission_id, granted_by) VALUES ?',
      [validPermIds.map((pId) => [userId, pId, adminUserId])]
    );
  }
}

// ===========================================================================
// Main Tasks (T12 - T18)
// ===========================================================================

// T12: List team members
export async function getUsers({ q, presence, status, page = 1, per_page = 20, currentUserPermissions = [] }) {
  const { page: currentPage, limit, offset } = getPagination({ page, per_page }, 20, 100);
  const isAdmin = currentUserPermissions.includes('user:manage');

  const predicates = ['1=1'];
  const params = [];

  if (!isAdmin) {
    predicates.push("u.status = 'ACTIVE'");
  } else if (status) {
    predicates.push('u.status = ?');
    params.push(status);
  }

  if (q?.trim()) {
    predicates.push('(u.first_name LIKE ? OR u.last_name LIKE ? OR u.username LIKE ? OR u.email LIKE ?)');
    const search = `%${q.trim()}%`;
    params.push(search, search, search, search);
  }

  const whereClause = predicates.join(' AND ');
  const [[rows], [countResult]] = await Promise.all([
    pool.query(
      `SELECT u.public_id, u.username, u.first_name, u.last_name, u.avatar_url,
              u.job_title, u.current_focus, u.status, u.last_active_at
         FROM users u WHERE ${whereClause}
        ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    ),
    pool.query(`SELECT COUNT(u.id) AS total FROM users u WHERE ${whereClause}`, params)
  ]);

  let users = rows.map((u) => ({
    public_id: u.public_id,
    username: u.username,
    first_name: u.first_name,
    last_name: u.last_name,
    avatar_url: u.avatar_url,
    job_title: u.job_title,
    current_focus: u.current_focus,
    presence: computePresence(u.last_active_at),
    last_active_at: u.last_active_at ? new Date(u.last_active_at).toISOString() : null
  }));

  if (presence) {
    users = users.filter((u) => u.presence.toLowerCase() === presence.toLowerCase());
  }

  return { page: currentPage, total: countResult[0]?.total ?? 0, users };
}

// T13: Get user or self profile
export async function getUserById({ targetId, include = '', currentUser }) {
  const isSelf = targetId === 'me' || targetId === currentUser.public_id;
  const isAdmin = currentUser.permissions?.includes('user:manage');
  const canAccessSensitive = isSelf || isAdmin;

  const sql = targetId === 'me'
    ? 'SELECT * FROM users WHERE id = ? LIMIT 1'
    : 'SELECT * FROM users WHERE public_id = ? LIMIT 1';
  const param = targetId === 'me' ? (currentUser.id || currentUser.uid) : targetId;

  const [rows] = await pool.query(sql, [param]);
  if (!rows.length) throw new AppError('User not found', 404, 'NOT_FOUND');
  const user = rows[0];

  const includes = include.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

  const [skillRows, permRows, sessionRows] = await Promise.all([
    pool.query('SELECT skill FROM user_skills WHERE user_id = ? ORDER BY skill ASC', [user.id]).then(([r]) => r),
    includes.includes('permissions') && canAccessSensitive
      ? pool.query(
          `SELECT p.module, p.slug, p.description
             FROM permissions p INNER JOIN user_permissions up ON up.permission_id = p.id
            WHERE up.user_id = ? ORDER BY p.module, p.slug`,
          [user.id]
        ).then(([r]) => r.map((p) => ({ ...p, granted: true })))
      : null,
    includes.includes('sessions') && canAccessSensitive
      ? pool.query(
          `SELECT id, ip_address, user_agent, last_used_at, created_at
             FROM sessions WHERE user_id = ? AND is_revoked = FALSE
            ORDER BY last_used_at DESC, created_at DESC`,
          [user.id]
        ).then(([r]) =>
          r.map((s, index) => ({
            id: s.id,
            ip_address: s.ip_address,
            user_agent: s.user_agent,
            last_used_at: s.last_used_at ? new Date(s.last_used_at).toISOString() : null,
            is_current: Boolean(isSelf && index === 0)
          }))
        )
      : null
  ]);

  return toUserDto(user, {
    canAccessSensitive,
    skills: skillRows.map((r) => r.skill),
    permissions: permRows,
    sessions: sessionRows
  });
}

// T14: Update profile
export async function updateUserProfile({ userId, updateData = {} }) {
  const { first_name, last_name, job_title, bio, current_focus, social_links, avatar_url, skills, password } = updateData;

  const updates = {};
  if (first_name !== undefined) updates.first_name = first_name ? String(first_name).trim() : null;
  if (last_name !== undefined) updates.last_name = last_name ? String(last_name).trim() : null; 
  if (job_title !== undefined) updates.job_title = job_title ? String(job_title).trim() : null; 
  if (bio !== undefined) updates.bio = bio ? String(bio).trim() : null;
  if (current_focus !== undefined) updates.current_focus = current_focus ? String(current_focus).trim() : null;
  if (avatar_url !== undefined) updates.avatar_url = avatar_url ? String(avatar_url).trim() : null;
  if (social_links !== undefined) {
    updates.social_links = typeof social_links === 'object' ? JSON.stringify(social_links) : social_links;
  }
  if (password?.trim()) {
    updates.password_hash = await bcrypt.hash(password.trim(), 10);
  }

  await withTransaction(async (conn) => {
    const keys = Object.keys(updates);
    if (keys.length > 0) {
      const setClause = keys.map((k) => `${k} = ?`).join(', ');
      await conn.query(`UPDATE users SET ${setClause} WHERE id = ?`, [...Object.values(updates), userId]);
    }
    if (Array.isArray(skills)) {
      await syncUserSkills(conn, userId, skills);
    }
  });

  return getUserById({ targetId: 'me', currentUser: { id: userId } });
}

// T15: Onboard team member
export async function createTeamMember({ full_name, email, permissions = [], adminUserId }) {
  const cleanEmail = String(email).trim().toLowerCase();
  const nameParts = String(full_name).trim().split(/\s+/);
  const firstName = nameParts[0];
  const lastName = nameParts.slice(1).join(' ') || firstName;
  const usernameBase = (nameParts.length > 1 ? `${nameParts[0]}.${nameParts[nameParts.length - 1]}` : cleanEmail.split('@')[0])
    .toLowerCase().replace(/[^a-z0-9._-]/g, '');

  const [existing] = await pool.query(
    'SELECT id FROM users WHERE email = ? OR username = ? LIMIT 1',
    [cleanEmail, usernameBase]
  );
  if (existing.length > 0) {
    throw new AppError('A user with this email or username already exists', 409, 'DUPLICATE_ENTRY');
  }

  const rawTempPassword = crypto.randomBytes(6).toString('base64').replace(/[^a-zA-Z0-9]/g, 'a') + '!9A';
  const passwordHash = await bcrypt.hash(rawTempPassword, 10);
  const publicId = crypto.randomUUID();

  await withTransaction(async (conn) => {
    const [insertResult] = await conn.query(
      `INSERT INTO users (public_id, username, email, password_hash, first_name, last_name, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', NOW())`,
      [publicId, usernameBase, cleanEmail, passwordHash, firstName, lastName]
    );

    if (Array.isArray(permissions) && permissions.length > 0) {
      await syncUserPermissions(conn, insertResult.insertId, permissions, adminUserId);
    }
  });

  sendWelcomeEmail(cleanEmail, rawTempPassword).catch((err) => {
    console.error('[Email Service Warning]:', err.message);
  });

  return {
    public_id: publicId,
    username: usernameBase,
    temporary_password: rawTempPassword,
    status: 'ACTIVE',
    created_at: new Date().toISOString()
  };
}

// T16: Update member status & permissions
export async function updateMemberStatusAndPermissions({ targetPublicId, status, permissions, adminUserId }) {
  const [users] = await pool.query('SELECT id FROM users WHERE public_id = ? LIMIT 1', [targetPublicId]);
  if (!users.length) throw new AppError('User not found', 404, 'NOT_FOUND');
  const targetUser = users[0];

  await withTransaction(async (conn) => {
    if (status) {
      await conn.query('UPDATE users SET status = ? WHERE id = ?', [status, targetUser.id]);
      if (String(status).toUpperCase() === 'SUSPENDED') {
        await conn.query(
          'UPDATE sessions SET is_revoked = TRUE WHERE user_id = ? AND is_revoked = FALSE',
          [targetUser.id]
        );
      }
    }

    if (Array.isArray(permissions)) {
      await syncUserPermissions(conn, targetUser.id, permissions, adminUserId);
    }
  });

  return { success: true };
}

// T17: Get visibility matrix
export async function getVisibilityMatrix({ type = 'task', page = 1, per_page = 20 }) {
  const { page: currentPage, limit, offset } = getPagination({ page, per_page }, 20, 100);
  const isTask = String(type).toLowerCase() !== 'resource';

  const table = isTask ? 'tasks' : 'resources';
  const idCol = isTask ? 'task_code' : 'public_id';

  const [[items], [countResult]] = await Promise.all([
    pool.query(
      `SELECT ${idCol} AS id, '${isTask ? 'task' : 'resource'}' AS type, title, description, is_public, updated_at
         FROM ${table} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      [limit, offset]
    ),
    pool.query(`SELECT COUNT(*) AS total FROM ${table}`)
  ]);

  return {
    page: currentPage,
    total: Number(countResult[0]?.total || 0),
    items: items.map((item) => ({
      ...item,
      is_public: Boolean(item.is_public),
      updated_at: item.updated_at ? new Date(item.updated_at).toISOString() : new Date().toISOString()
    }))
  };
}

// T18: Bulk update visibility
export async function bulkUpdateVisibility({ target, is_public }) {
  if (!target) {
    throw new AppError("Target ('tasks' or 'resources') is required", 400, 'VALIDATION_ERROR');
  }
  if (typeof is_public !== 'boolean') {
    throw new AppError("'is_public' must be a boolean", 400, 'VALIDATION_ERROR');
  }

  const normTarget = String(target).trim().toLowerCase();
  if (normTarget !== 'tasks' && normTarget !== 'task' && normTarget !== 'resources' && normTarget !== 'resource') {
    throw new AppError("Target must be either 'tasks' or 'resources'", 400, 'VALIDATION_ERROR');
  }

  const table = (normTarget === 'tasks' || normTarget === 'task') ? 'tasks' : 'resources';
  await pool.query(`UPDATE ${table} SET is_public = ?, updated_at = NOW()`, [is_public]);
  const [countRows] = await pool.query(`SELECT COUNT(*) AS total FROM ${table}`);

  return { updated: Number(countRows[0]?.total || 0) };
}