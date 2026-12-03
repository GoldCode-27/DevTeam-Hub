/**
 * @file userController.js
 * @description Request handler for user management routes (Tasks T12 - T18).
 */

import * as userService from '../services/userService.js';

export const wrap = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(message, statusCode = 400, code = 'VALIDATION_ERROR', details = []) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

export const fail = (details, status = 422, code = 'VALIDATION_ERROR') => {
  throw new HttpError('Validation failed', status, code, details);
};

const ID_PATTERN = /^[A-Za-z0-9-]{1,36}$/;
export const getTargetId = (req) => {
  const { id } = req.params;
  if (!id || !ID_PATTERN.test(id)) {
    fail([{ field: 'id', message: 'Invalid user identifier' }]);
  }
  return id;
};

const parseProfileUpdateFields = (body = {}) => {
  const errors = [];
  const out = {};

  if (body.first_name !== undefined) out.first_name = String(body.first_name).trim();
  if (body.last_name !== undefined) out.last_name = String(body.last_name).trim();
  if (body.job_title !== undefined) out.job_title = String(body.job_title).trim();
  if (body.current_focus !== undefined) out.current_focus = String(body.current_focus).trim();
  if (body.avatar_url !== undefined) out.avatar_url = String(body.avatar_url).trim();

  if (body.bio !== undefined) {
    const bio = String(body.bio).trim();
    if (bio.length > 500) errors.push({ field: 'bio', message: 'Bio cannot exceed 500 characters' });
    else out.bio = bio;
  }

  if (body.skills !== undefined) {
    if (!Array.isArray(body.skills)) errors.push({ field: 'skills', message: 'Skills must be an array' });
    else out.skills = body.skills.map((s) => String(s).trim()).filter(Boolean);
  }

  if (body.social_links !== undefined) {
    out.social_links = typeof body.social_links === 'object' ? body.social_links : {};
  }

  if (body.password !== undefined && String(body.password).trim() !== '') {
    const pass = String(body.password).trim();
    if (pass.length < 6) errors.push({ field: 'password', message: 'Password must be at least 6 characters' });
    else out.password = pass;
  }

  if (errors.length) fail(errors);
  return out;
};

const parseOnboardFields = (body = {}) => {
  const errors = [];
  const full_name = String(body.full_name ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();

  if (!full_name) errors.push({ field: 'full_name', message: 'Full name is required' });
  if (!email) errors.push({ field: 'email', message: 'Email address is required' });
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push({ field: 'email', message: 'Must be a valid email address' });
  }

  if (errors.length) fail(errors, 400);

  const permissions = Array.isArray(body.permissions)
    ? body.permissions.map((p) => String(p).trim()).filter(Boolean)
    : [];

  return { full_name, email, permissions };
};

// T12: List team members
export const listUsers = wrap(async (req, res) => {
  const { page, per_page, q, presence, status } = req.query;
  const data = await userService.getUsers({
    q,
    presence,
    status,
    page,
    per_page,
    currentUserPermissions: req.user?.permissions || []
  });
  res.json(data);
});

// T13: Get user profile
export const getUserProfile = wrap(async (req, res) => {
  const id = getTargetId(req);
  const data = await userService.getUserById({
    targetId: id,
    include: req.query.include,
    currentUser: req.user,
    clientIp: req.ip || req.socket.remoteAddress,
    clientUserAgent: req.headers['user-agent']
  });
  res.json(data);
});

// T14: Update profile
export const updateMyProfile = wrap(async (req, res) => {
  const userId = req.user.id || req.user.uid;
  const fields = parseProfileUpdateFields(req.body);
  const data = await userService.updateUserProfile({ userId, updateData: fields });
  res.json(data);
});

// T15: Onboard user
export const onboardUser = wrap(async (req, res) => {
  const payload = parseOnboardFields(req.body);
  const adminUserId = req.user.id || req.user.uid;
  const data = await userService.createTeamMember({ ...payload, adminUserId });
  res.status(201).json(data);
});

// T16: Update member by admin
export const updateMemberByAdmin = wrap(async (req, res) => {
  const targetPublicId = getTargetId(req);
  const { status, permissions } = req.body ?? {};
  const adminUserId = req.user.id || req.user.uid;

  const data = await userService.updateMemberStatusAndPermissions({
    targetPublicId,
    status,
    permissions,
    adminUserId
  });
  res.json(data);
});

// T17: Get visibility matrix
export const getVisibility = wrap(async (req, res) => {
  const { type, page, per_page } = req.query;
  const data = await userService.getVisibilityMatrix({ type, page, per_page });
  res.json(data);
});

// T18: Bulk update visibility
export const updateVisibilityBulk = wrap(async (req, res) => {
  const { target, is_public } = req.body ?? {};
  const data = await userService.bulkUpdateVisibility({ target, is_public });
  res.json(data);
});

export default {
  listUsers,
  getUserProfile,
  updateMyProfile,
  onboardUser,
  updateMemberByAdmin,
  getVisibility,
  updateVisibilityBulk
};