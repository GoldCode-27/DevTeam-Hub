import { v4 as uuidv4 } from 'uuid';
import db from '../config/db.js';
import AppError from '../utils/appError.js';

/**
 * Chat Service (Developer 7)
 * Business logic and database access for the Chat module.
 *
 * db.js exports { pool, safeQuery }.
 *  - safeQuery(sql, params): one prepared statement, returns rows / result header.
 *  - pool.getConnection(): used when several statements must succeed together.
 */
const { pool, safeQuery } = db;

/* -------------------------------------------------------------------------- */
/*  Constants                                                                  */
/* -------------------------------------------------------------------------- */

const DIRECT_MESSAGE = 'DIRECT_MESSAGE';
const CHAT_TYPES = ['PUBLIC_CHANNEL', 'PRIVATE_CHANNEL', DIRECT_MESSAGE];
const DEFAULT_CHAT_TYPE = 'PUBLIC_CHANNEL';

// Creating a channel needs one of these permissions.
// 'user:manage' (administrators) is accepted because the seed data does not
// define 'chat:create_channel' yet. Direct messages need no permission.
const CHANNEL_CREATE_PERMISSIONS = ['chat:create_channel', 'user:manage'];

const MAX_NAME_LENGTH = 100; // chats.name is VARCHAR(100)
const MAX_USER_ID_LENGTH = 36; // users.public_id is CHAR(36)
const MAX_MEMBERS_PER_REQUEST = 100;

/* -------------------------------------------------------------------------- */
/*  T40: List chats                                                            */
/* -------------------------------------------------------------------------- */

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

/* -------------------------------------------------------------------------- */
/*  T41: Create a chat                                                         */
/* -------------------------------------------------------------------------- */

/** Finds an existing direct message that has both users as members. */
const FIND_DIRECT_MESSAGE_SQL = `
  SELECT c.public_id
    FROM chats c
   INNER JOIN chat_members a ON a.chat_id = c.id AND a.user_id = ?
   INNER JOIN chat_members b ON b.chat_id = c.id AND b.user_id = ?
   WHERE c.type = 'DIRECT_MESSAGE'
   LIMIT 1
`;

const INSERT_CHAT_SQL = `
  INSERT INTO chats (public_id, name, type, created_by)
  VALUES (?, ?, ?, ?)
`;

const validationError = (details) =>
  new AppError('Validation failed', 422, 'VALIDATION_ERROR', details);

/**
 * Validates and normalises the request body.
 * @returns {{ type: string, name: string, memberPublicIds: string[] }}
 * @throws {AppError} 422 VALIDATION_ERROR with field-level details
 */
const validateCreateChatPayload = (payload) => {
  const body = payload || {};
  const details = [];

  // type
  const type = body.type === undefined ? DEFAULT_CHAT_TYPE : body.type;
  if (!CHAT_TYPES.includes(type)) {
    details.push({
      field: 'type',
      message: `type must be one of: ${CHAT_TYPES.join(', ')}`,
    });
  }

  // name (required for channels, optional for direct messages)
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (type !== DIRECT_MESSAGE && name.length === 0) {
    details.push({ field: 'name', message: 'name is required for channels' });
  }
  if (name.length > MAX_NAME_LENGTH) {
    details.push({
      field: 'name',
      message: `name must be at most ${MAX_NAME_LENGTH} characters`,
    });
  }

  // member_ids: user public ids (UUID strings)
  const rawIds = body.member_ids === undefined ? [] : body.member_ids;
  const idsAreValid =
    Array.isArray(rawIds) &&
    rawIds.every(
      (id) =>
        typeof id === 'string' && id.length > 0 && id.length <= MAX_USER_ID_LENGTH,
    );
  if (!idsAreValid) {
    details.push({
      field: 'member_ids',
      message: 'member_ids must be an array of user ids',
    });
  }

  const memberPublicIds = idsAreValid ? [...new Set(rawIds)] : [];
  if (memberPublicIds.length > MAX_MEMBERS_PER_REQUEST) {
    details.push({
      field: 'member_ids',
      message: `at most ${MAX_MEMBERS_PER_REQUEST} members per request`,
    });
  }
  if (idsAreValid && type === DIRECT_MESSAGE && memberPublicIds.length !== 1) {
    details.push({
      field: 'member_ids',
      message: 'a direct message needs exactly one other member',
    });
  }

  if (details.length > 0) {
    throw validationError(details);
  }

  return { type, name, memberPublicIds };
};

/** Channels need a permission; direct messages are open to every member. */
const assertCanCreateChat = (user, type) => {
  if (type === DIRECT_MESSAGE) return;

  const permissions = user.permissions || [];
  const allowed = CHANNEL_CREATE_PERMISSIONS.some((slug) =>
    permissions.includes(slug),
  );
  if (!allowed) {
    throw new AppError(
      'You do not have permission to create channels',
      403,
      'FORBIDDEN',
    );
  }
};

/** Loads the active users that match the given public ids. */
const findActiveUsersByPublicIds = async (publicIds) => {
  if (publicIds.length === 0) return [];

  const placeholders = publicIds.map(() => '?').join(', ');
  return safeQuery(
    `SELECT id, public_id, username
       FROM users
      WHERE status = 'ACTIVE' AND public_id IN (${placeholders})`,
    publicIds,
  );
};

/** Every requested member must exist and be ACTIVE. */
const assertAllMembersFound = (requestedIds, foundUsers) => {
  const foundIds = new Set(foundUsers.map((user) => user.public_id));
  const missing = requestedIds.filter((id) => !foundIds.has(id));

  if (missing.length > 0) {
    throw validationError(
      missing.map((id) => ({
        field: 'member_ids',
        message: `Unknown or inactive user: ${id}`,
      })),
    );
  }
};

/**
 * Inserts the chat and all its members in one transaction,
 * so a chat is never created without its members.
 * @returns {Promise<string>} the new chat's public_id
 */
const insertChatWithMembers = async ({ name, type, creatorId, memberIds }) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const publicId = uuidv4();
    const [chatResult] = await connection.execute(INSERT_CHAT_SQL, [
      publicId,
      name,
      type,
      creatorId,
    ]);
    const chatId = chatResult.insertId;

    const rowsSql = memberIds.map(() => '(?, ?)').join(', ');
    const rowsParams = memberIds.flatMap((userId) => [chatId, userId]);
    await connection.execute(
      `INSERT INTO chat_members (chat_id, user_id) VALUES ${rowsSql}`,
      rowsParams,
    );

    await connection.commit();
    return publicId;
  } catch (error) {
    await connection.rollback().catch(() => {}); // never hide the original error
    throw error;
  } finally {
    connection.release();
  }
};

/** Direct message: reuse the existing one, otherwise create it. */
const createOrReuseDirectMessage = async (currentUser, otherUser, requestedName) => {
  if (otherUser.id === currentUser.id) {
    throw validationError([
      {
        field: 'member_ids',
        message: 'You cannot start a direct message with yourself',
      },
    ]);
  }

  const existingPublicId = await findDirectMessage(currentUser.id, otherUser.id);
  if (existingPublicId) {
    return { publicId: existingPublicId, created: false };
  }

  const title =
    requestedName ||
    [currentUser.username, otherUser.username].sort().join(', ');

  const publicId = await insertChatWithMembers({
    name: title.slice(0, MAX_NAME_LENGTH),
    type: DIRECT_MESSAGE,
    creatorId: currentUser.id,
    memberIds: [currentUser.id, otherUser.id],
  });
  return { publicId, created: true };
};

const findDirectMessage = async (userIdA, userIdB) => {
  const rows = await safeQuery(FIND_DIRECT_MESSAGE_SQL, [userIdA, userIdB]);
  return rows.length > 0 ? rows[0].public_id : null;
};

/**
 * T41: Create a channel or a direct message.
 * @param {object} currentUser - req.user (id, username, permissions)
 * @param {object} payload - req.body { name, type, member_ids }
 * @returns {Promise<{ publicId: string, created: boolean }>}
 */
export const createChat = async (currentUser, payload) => {
  const { type, name, memberPublicIds } = validateCreateChatPayload(payload);
  assertCanCreateChat(currentUser, type);

  const members = await findActiveUsersByPublicIds(memberPublicIds);
  assertAllMembersFound(memberPublicIds, members);

  if (type === DIRECT_MESSAGE) {
    return createOrReuseDirectMessage(currentUser, members[0], name);
  }

  // The creator is always a member; duplicates are removed.
  const memberIds = [...new Set([currentUser.id, ...members.map((m) => m.id)])];
  const publicId = await insertChatWithMembers({
    name,
    type,
    creatorId: currentUser.id,
    memberIds,
  });
  return { publicId, created: true };
};
