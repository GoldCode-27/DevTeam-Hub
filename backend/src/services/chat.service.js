import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import db from '../config/db.js';
import AppError from '../utils/appError.js';
import { generateSignedDownloadUrl } from '../utils/storage.js';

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

/* -------------------------------------------------------------------------- */
/*  T42: Get chat details                                                      */
/* -------------------------------------------------------------------------- */

const ALLOWED_INCLUDES = ['pins', 'files'];
const MAX_PINS = 50;
const MAX_FILES = 100;
const MAX_PUBLIC_ID_LENGTH = 36; // chats.public_id is CHAR(36)

// Presence thresholds from the API docs (same rule as userService).
// Kept here because userService.computePresence is not exported and other
// developers' files must not be changed.
const ONLINE_WITHIN_MINUTES = 2;
const AWAY_WITHIN_MINUTES = 15;

/** The chat, but only if the user is a member (non-members get nothing). */
const FIND_CHAT_FOR_MEMBER_SQL = `
  SELECT c.id, c.public_id, c.name, c.type, c.created_by
    FROM chats c
   INNER JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
   WHERE c.public_id = ?
`;

const LIST_CHAT_MEMBERS_SQL = `
  SELECT u.public_id, u.username, u.first_name, u.last_name,
         u.avatar_url, u.last_active_at
    FROM chat_members m
   INNER JOIN users u ON u.id = m.user_id
   WHERE m.chat_id = ?
   ORDER BY u.first_name ASC, u.last_name ASC, u.username ASC
`;

/** Pinned messages (newest pin first). Deleted messages are not shown. */
const LIST_CHAT_PINS_SQL = `
  SELECT msg.id, msg.content, msg.attachment_url, msg.is_edited,
         msg.deleted_at, msg.created_at,
         s.public_id  AS sender_public_id,
         s.username   AS sender_username,
         s.first_name AS sender_first_name,
         s.last_name  AS sender_last_name,
         s.avatar_url AS sender_avatar_url,
         pb.public_id  AS pinned_by_public_id,
         pb.username   AS pinned_by_username,
         pb.first_name AS pinned_by_first_name,
         pb.last_name  AS pinned_by_last_name,
         pb.avatar_url AS pinned_by_avatar_url
    FROM chat_pins p
   INNER JOIN messages msg ON msg.id = p.message_id
   INNER JOIN users s ON s.id = msg.sender_id
    LEFT JOIN users pb ON pb.id = p.pinned_by
   WHERE p.chat_id = ?
     AND msg.deleted_at IS NULL
   ORDER BY p.pinned_at DESC, msg.id DESC
   LIMIT ${MAX_PINS}
`;

/** Files shared in the chat (newest first). Deleted messages are not shown. */
const LIST_CHAT_FILES_SQL = `
  SELECT msg.id AS message_id, msg.attachment_url,
         s.public_id  AS sender_public_id,
         s.username   AS sender_username,
         s.first_name AS sender_first_name,
         s.last_name  AS sender_last_name,
         s.avatar_url AS sender_avatar_url
    FROM messages msg
   INNER JOIN users s ON s.id = msg.sender_id
   WHERE msg.chat_id = ?
     AND msg.attachment_url IS NOT NULL
     AND msg.deleted_at IS NULL
   ORDER BY msg.id DESC
   LIMIT ${MAX_FILES}
`;

/** online (<= 2 min), away (<= 15 min), otherwise offline. */
const computePresence = (lastActiveAt) => {
  if (!lastActiveAt) return 'offline';

  const minutesAgo = (Date.now() - new Date(lastActiveAt).getTime()) / 60000;
  if (minutesAgo <= ONLINE_WITHIN_MINUTES) return 'online';
  if (minutesAgo <= AWAY_WITHIN_MINUTES) return 'away';
  return 'offline';
};

const toIsoString = (value) => (value ? new Date(value).toISOString() : null);

/**
 * Builds the "U" object from the API docs out of columns that share a prefix
 * (e.g. sender_public_id, sender_username ...). Returns null when absent.
 */
const toUserSummary = (row, prefix = '') => {
  const publicId = row[`${prefix}public_id`];
  if (!publicId) return null;

  return {
    public_id: publicId,
    username: row[`${prefix}username`],
    first_name: row[`${prefix}first_name`],
    last_name: row[`${prefix}last_name`],
    avatar_url: row[`${prefix}avatar_url`] ?? null,
  };
};

/**
 * Stored attachment value -> link the client can open.
 * Uploaded files are stored as a relative path (uploads/chat/...) and get a
 * short-lived signed download link on every read, the same way resources do.
 * A value that already is an http(s) link is returned unchanged.
 */
const toAttachmentUrl = (storedValue) => {
  if (!storedValue) return null;
  if (/^https?:\/\//i.test(storedValue)) return storedValue;
  return generateSignedDownloadUrl(storedValue, path.basename(storedValue));
};

/**
 * The "MSG" object from the API docs. Reused by the message endpoints.
 * A deleted message keeps its place in the thread but shows no content,
 * attachment, reactions or pin state.
 */
const toMessage = (row, { pinned, reactions }) => {
  const isDeleted = Boolean(row.deleted_at);
  return {
    id: Number(row.id),
    sender: toUserSummary(row, 'sender_'),
    content: isDeleted ? null : row.content,
    attachment_url: isDeleted ? null : toAttachmentUrl(row.attachment_url),
    is_edited: Boolean(row.is_edited),
    deleted_at: isDeleted ? toIsoString(row.deleted_at) : null,
    pinned: isDeleted ? false : pinned,
    reactions: isDeleted ? [] : reactions,
    created_at: toIsoString(row.created_at),
  };
};

/** Turns ?include=pins,files into ['pins', 'files']. Unknown values are ignored. */
const parseIncludes = (rawInclude) => {
  const raw = Array.isArray(rawInclude) ? rawInclude.join(',') : rawInclude;
  if (typeof raw !== 'string') return [];

  return raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => ALLOWED_INCLUDES.includes(value));
};

const findChatForMember = async (userId, chatPublicId) => {
  const isValidId =
    typeof chatPublicId === 'string' &&
    chatPublicId.length > 0 &&
    chatPublicId.length <= MAX_PUBLIC_ID_LENGTH;
  if (!isValidId) return null;

  const rows = await safeQuery(FIND_CHAT_FOR_MEMBER_SQL, [userId, chatPublicId]);
  return rows.length > 0 ? rows[0] : null;
};

const listChatMembers = async (chatId) => {
  const rows = await safeQuery(LIST_CHAT_MEMBERS_SQL, [chatId]);
  return rows.map((row) => ({
    ...toUserSummary(row),
    presence: computePresence(row.last_active_at),
  }));
};

/**
 * Reaction chips for the given messages:
 * Map<messageId, [{ emoji, count, reacted_by_me }]>
 */
const loadReactionsByMessage = async (messageIds, currentUserId) => {
  const reactionsByMessage = new Map();
  if (messageIds.length === 0) return reactionsByMessage;

  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await safeQuery(
    `SELECT message_id, emoji,
            COUNT(*) AS reaction_count,
            MAX(user_id = ?) AS reacted_by_me
       FROM message_reactions
      WHERE message_id IN (${placeholders})
      GROUP BY message_id, emoji
      ORDER BY MIN(created_at) ASC`,
    [currentUserId, ...messageIds],
  );

  rows.forEach((row) => {
    const key = Number(row.message_id);
    if (!reactionsByMessage.has(key)) reactionsByMessage.set(key, []);
    reactionsByMessage.get(key).push({
      emoji: row.emoji,
      count: Number(row.reaction_count),
      reacted_by_me: Boolean(Number(row.reacted_by_me)),
    });
  });

  return reactionsByMessage;
};

const listChatPins = async (chatId, currentUserId) => {
  const rows = await safeQuery(LIST_CHAT_PINS_SQL, [chatId]);
  if (rows.length === 0) return [];

  const reactionsByMessage = await loadReactionsByMessage(
    rows.map((row) => Number(row.id)),
    currentUserId,
  );

  return rows.map((row) => ({
    message: toMessage(row, {
      pinned: true,
      reactions: reactionsByMessage.get(Number(row.id)) || [],
    }),
    pinned_by: toUserSummary(row, 'pinned_by_'),
  }));
};

const listChatFiles = async (chatId) => {
  const rows = await safeQuery(LIST_CHAT_FILES_SQL, [chatId]);
  return rows.map((row) => ({
    message_id: Number(row.message_id),
    attachment_url: toAttachmentUrl(row.attachment_url),
    sender: toUserSummary(row, 'sender_'),
  }));
};

/**
 * T42: Chat details.
 * Only members can see a chat. For everyone else (including unknown ids) the
 * answer is 404, so the existence of private chats is never revealed.
 * @param {object} currentUser - req.user
 * @param {string} chatPublicId - :id from the URL (chats.public_id)
 * @param {string|string[]} rawInclude - ?include=pins,files
 */
export const getChatDetails = async (currentUser, chatPublicId, rawInclude) => {
  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  const includes = parseIncludes(rawInclude);
  const members = await listChatMembers(chat.id);

  const details = {
    public_id: chat.public_id,
    name: chat.name,
    type: chat.type,
    member_count: members.length,
    members,
  };

  if (includes.includes('pins')) {
    details.pins = await listChatPins(chat.id, currentUser.id);
  }
  if (includes.includes('files')) {
    details.files = await listChatFiles(chat.id);
  }

  return details;
};

/* -------------------------------------------------------------------------- */
/*  T43: Update a chat or its membership                                       */
/* -------------------------------------------------------------------------- */

// Chat-level changes (rename, add or remove other members) are limited to the
// chat creator and administrators. Muting, marking as read and leaving only
// change the caller's own membership, so every member may do those.
const CHAT_MANAGE_PERMISSION = 'user:manage';

const LIST_CHAT_MEMBER_IDS_SQL = `
  SELECT user_id FROM chat_members WHERE chat_id = ?
`;

const UPDATE_CHAT_NAME_SQL = `UPDATE chats SET name = ? WHERE id = ?`;

const UPDATE_MEMBER_MUTE_SQL = `
  UPDATE chat_members SET is_muted = ? WHERE chat_id = ? AND user_id = ?
`;

/**
 * Moves the read pointer forward only, and never past the newest message of
 * the chat, so a wrong client value can not hide future messages.
 * Params: [requestedId, chatId, chatId, userId]
 */
const MARK_READ_SQL = `
  UPDATE chat_members
     SET last_read_message_id = GREATEST(
           COALESCE(last_read_message_id, 0),
           LEAST(?, (SELECT COALESCE(MAX(id), 0) FROM messages WHERE chat_id = ?)))
   WHERE chat_id = ? AND user_id = ?
`;

/** Validates a list of user public ids; pushes problems into `details`. */
const parseUserIdList = (rawValue, field, details) => {
  if (rawValue === undefined) return [];

  const isValid =
    Array.isArray(rawValue) &&
    rawValue.every(
      (id) =>
        typeof id === 'string' && id.length > 0 && id.length <= MAX_USER_ID_LENGTH,
    );
  if (!isValid) {
    details.push({ field, message: `${field} must be an array of user ids` });
    return [];
  }

  const uniqueIds = [...new Set(rawValue)];
  if (uniqueIds.length > MAX_MEMBERS_PER_REQUEST) {
    details.push({
      field,
      message: `at most ${MAX_MEMBERS_PER_REQUEST} members per request`,
    });
    return [];
  }
  return uniqueIds;
};

/**
 * Validates the PATCH body. Every field is optional ("send only what changes"),
 * but at least one must be present.
 * @throws {AppError} 422 VALIDATION_ERROR with field-level details
 */
const validateUpdateChatPayload = (payload) => {
  const body = payload || {};
  const details = [];

  let name;
  if (body.name !== undefined) {
    const trimmed = typeof body.name === 'string' ? body.name.trim() : '';
    if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) {
      details.push({
        field: 'name',
        message: `name must be 1 to ${MAX_NAME_LENGTH} characters`,
      });
    } else {
      name = trimmed;
    }
  }

  const addIds = parseUserIdList(body.add_member_ids, 'add_member_ids', details);
  const removeIds = parseUserIdList(
    body.remove_member_ids,
    'remove_member_ids',
    details,
  );
  if (addIds.some((id) => removeIds.includes(id))) {
    details.push({
      field: 'remove_member_ids',
      message: 'A user can not be added and removed in the same request',
    });
  }

  let isMuted;
  if (body.is_muted !== undefined) {
    if (typeof body.is_muted === 'boolean') {
      isMuted = body.is_muted;
    } else {
      details.push({ field: 'is_muted', message: 'is_muted must be true or false' });
    }
  }

  let lastReadMessageId;
  if (body.last_read_message_id !== undefined) {
    if (Number.isInteger(body.last_read_message_id) && body.last_read_message_id >= 0) {
      lastReadMessageId = body.last_read_message_id;
    } else {
      details.push({
        field: 'last_read_message_id',
        message: 'last_read_message_id must be a whole number (0 or more)',
      });
    }
  }

  const hasAnyField = [
    body.name,
    body.add_member_ids,
    body.remove_member_ids,
    body.is_muted,
    body.last_read_message_id,
  ].some((value) => value !== undefined);
  if (!hasAnyField) {
    details.push({ field: 'body', message: 'Send at least one field to change' });
  }

  if (details.length > 0) {
    throw validationError(details);
  }

  return { name, addIds, removeIds, isMuted, lastReadMessageId };
};

/** Looks up users by public id regardless of status (needed to remove them). */
const findUsersByPublicIds = async (publicIds) => {
  if (publicIds.length === 0) return [];

  const placeholders = publicIds.map(() => '?').join(', ');
  return safeQuery(
    `SELECT id, public_id, username FROM users WHERE public_id IN (${placeholders})`,
    publicIds,
  );
};

const assertAllUsersExist = (requestedIds, foundUsers, field) => {
  const foundIds = new Set(foundUsers.map((user) => user.public_id));
  const missing = requestedIds.filter((id) => !foundIds.has(id));

  if (missing.length > 0) {
    throw validationError(
      missing.map((id) => ({ field, message: `Unknown user: ${id}` })),
    );
  }
};

/** Writes every requested change in one transaction (all or nothing). */
const applyChatUpdates = async ({
  chat,
  currentUserId,
  changes,
  addUserIds,
  removeUserIds,
}) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    if (changes.name !== undefined) {
      await connection.execute(UPDATE_CHAT_NAME_SQL, [changes.name, chat.id]);
    }

    if (changes.isMuted !== undefined) {
      await connection.execute(UPDATE_MEMBER_MUTE_SQL, [
        changes.isMuted ? 1 : 0,
        chat.id,
        currentUserId,
      ]);
    }

    if (changes.lastReadMessageId !== undefined) {
      await connection.execute(MARK_READ_SQL, [
        changes.lastReadMessageId,
        chat.id,
        chat.id,
        currentUserId,
      ]);
    }

    if (addUserIds.length > 0) {
      const rowsSql = addUserIds.map(() => '(?, ?)').join(', ');
      const rowsParams = addUserIds.flatMap((userId) => [chat.id, userId]);
      // IGNORE: adding someone who is already a member is not an error.
      await connection.execute(
        `INSERT IGNORE INTO chat_members (chat_id, user_id) VALUES ${rowsSql}`,
        rowsParams,
      );
    }

    if (removeUserIds.length > 0) {
      const placeholders = removeUserIds.map(() => '?').join(', ');
      await connection.execute(
        `DELETE FROM chat_members WHERE chat_id = ? AND user_id IN (${placeholders})`,
        [chat.id, ...removeUserIds],
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback().catch(() => {}); // never hide the original error
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * T43: Update a chat or the caller's membership.
 *  - name, add_member_ids, remove_member_ids: creator or administrator only
 *    (a member may always remove only themselves = leave the channel).
 *  - is_muted, last_read_message_id: any member, own membership only.
 *  - Direct messages can not be renamed and their members can not change.
 * @returns {Promise<{ success: true }>}
 */
export const updateChat = async (currentUser, chatPublicId, payload) => {
  const changes = validateUpdateChatPayload(payload);

  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  const changesStructure =
    changes.name !== undefined ||
    changes.addIds.length > 0 ||
    changes.removeIds.length > 0;
  if (chat.type === DIRECT_MESSAGE && changesStructure) {
    throw validationError([
      {
        field: 'body',
        message: 'A direct message can not be renamed and its members can not change',
      },
    ]);
  }

  const addUsers = await findActiveUsersByPublicIds(changes.addIds);
  assertAllMembersFound(changes.addIds, addUsers);

  const removeUsers = await findUsersByPublicIds(changes.removeIds);
  assertAllUsersExist(changes.removeIds, removeUsers, 'remove_member_ids');

  // Who may do it?
  const permissions = currentUser.permissions || [];
  const canManage =
    Number(chat.created_by) === Number(currentUser.id) ||
    permissions.includes(CHAT_MANAGE_PERMISSION);
  const removesOnlyMyself =
    removeUsers.length > 0 &&
    removeUsers.every((user) => Number(user.id) === Number(currentUser.id));
  const needsManager =
    changes.name !== undefined ||
    addUsers.length > 0 ||
    (removeUsers.length > 0 && !removesOnlyMyself);
  if (needsManager && !canManage) {
    throw new AppError(
      'Only the chat creator or an administrator can rename a chat or change its members',
      403,
      'FORBIDDEN',
    );
  }

  // A chat must never end up with no members.
  const currentRows = await safeQuery(LIST_CHAT_MEMBER_IDS_SQL, [chat.id]);
  const remaining = new Set(currentRows.map((row) => Number(row.user_id)));
  removeUsers.forEach((user) => remaining.delete(Number(user.id)));
  addUsers.forEach((user) => remaining.add(Number(user.id)));
  if (remaining.size === 0) {
    throw validationError([
      { field: 'remove_member_ids', message: 'A chat must keep at least one member' },
    ]);
  }

  await applyChatUpdates({
    chat,
    currentUserId: currentUser.id,
    changes,
    addUserIds: addUsers.map((user) => user.id),
    removeUserIds: removeUsers.map((user) => user.id),
  });

  return { success: true };
};

/* -------------------------------------------------------------------------- */
/*  T44: List messages                                                         */
/* -------------------------------------------------------------------------- */

const DEFAULT_MESSAGE_PAGE_SIZE = 50;
const MAX_MESSAGE_PAGE_SIZE = 100;

/** One message with its sender and pin state (the "MSG" object source). */
const MESSAGE_SELECT_SQL = `
  SELECT msg.id, msg.content, msg.attachment_url, msg.is_edited,
         msg.deleted_at, msg.created_at,
         EXISTS (SELECT 1 FROM chat_pins p WHERE p.message_id = msg.id) AS is_pinned,
         s.public_id  AS sender_public_id,
         s.username   AS sender_username,
         s.first_name AS sender_first_name,
         s.last_name  AS sender_last_name,
         s.avatar_url AS sender_avatar_url
    FROM messages msg
   INNER JOIN users s ON s.id = msg.sender_id
`;

/**
 * One page of messages, newest first, using the (chat_id, id) index.
 * `fetchLimit` is always a validated whole number, so it is written into the
 * SQL text: MySQL prepared statements can reject a `LIMIT ?` placeholder.
 * Params: [chatId] or [chatId, beforeId]
 */
const buildListMessagesSql = ({ hasCursor, fetchLimit }) => `
  ${MESSAGE_SELECT_SQL}
   WHERE msg.chat_id = ?
     ${hasCursor ? 'AND msg.id < ?' : ''}
   ORDER BY msg.id DESC
   LIMIT ${fetchLimit}
`;

/** Query-string values arrive as text; accept only plain whole numbers. */
const toWholeNumber = (value) =>
  typeof value === 'string' && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : Number.NaN;

/**
 * Reads before_id and limit from the query string.
 * @throws {AppError} 422 VALIDATION_ERROR for invalid values
 */
const parseMessagePaging = (query) => {
  const source = query || {};
  const details = [];
  let beforeId;
  let limit = DEFAULT_MESSAGE_PAGE_SIZE;

  if (source.before_id !== undefined) {
    const value = toWholeNumber(source.before_id);
    if (!Number.isSafeInteger(value) || value < 1) {
      details.push({
        field: 'before_id',
        message: 'before_id must be a positive whole number',
      });
    } else {
      beforeId = value;
    }
  }

  if (source.limit !== undefined) {
    const value = toWholeNumber(source.limit);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_MESSAGE_PAGE_SIZE) {
      details.push({
        field: 'limit',
        message: `limit must be between 1 and ${MAX_MESSAGE_PAGE_SIZE}`,
      });
    } else {
      limit = value;
    }
  }

  if (details.length > 0) {
    throw validationError(details);
  }

  return { beforeId, limit };
};

/**
 * T44: Message history of a chat (members only).
 * Cursor paging: the first call returns the newest messages; to load older
 * ones the client sends before_id = the smallest message id it already has.
 * Messages inside a page are ordered oldest to newest, ready to display.
 * has_more is true when older messages exist.
 * Deleted messages stay in the thread with content null.
 * @param {object} currentUser - req.user
 * @param {string} chatPublicId - :id from the URL
 * @param {object} query - req.query { before_id, limit }
 * @returns {Promise<{ messages: Array, has_more: boolean }>}
 */
export const listMessages = async (currentUser, chatPublicId, query) => {
  const { beforeId, limit } = parseMessagePaging(query);

  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  // Ask for one extra row: if it exists, an older page exists too.
  const hasCursor = beforeId !== undefined;
  const rows = await safeQuery(
    buildListMessagesSql({ hasCursor, fetchLimit: limit + 1 }),
    hasCursor ? [chat.id, beforeId] : [chat.id],
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows; // newest first

  const reactionsByMessage = await loadReactionsByMessage(
    pageRows.map((row) => Number(row.id)),
    currentUser.id,
  );

  const messages = pageRows
    .slice()
    .reverse() // oldest first inside the page
    .map((row) =>
      toMessage(row, {
        pinned: Boolean(Number(row.is_pinned)),
        reactions: reactionsByMessage.get(Number(row.id)) || [],
      }),
    );

  return { messages, has_more: hasMore };
};

/* -------------------------------------------------------------------------- */
/*  T45 to T47: Send, edit (pin, react) and delete messages                    */
/* -------------------------------------------------------------------------- */

const MAX_MESSAGE_LENGTH = 4000;
const MAX_MENTIONS_PER_MESSAGE = 20;
const MAX_PINS_PER_CHAT = 50; // same limit T42 uses when it lists pins
const MAX_EMOJI_CODE_POINTS = 16;
const REACTION_OPERATIONS = ['add', 'remove'];

const FIND_MESSAGE_ROW_SQL = `
  SELECT id, sender_id, content, attachment_url, deleted_at
    FROM messages
   WHERE id = ? AND chat_id = ?
`;

const INSERT_MESSAGE_SQL = `
  INSERT INTO messages (chat_id, sender_id, content, attachment_url)
  VALUES (?, ?, ?, ?)
`;

/** Sending a message means the sender has read everything up to it. */
const MARK_SENDER_READ_SQL = `
  UPDATE chat_members
     SET last_read_message_id = GREATEST(COALESCE(last_read_message_id, 0), ?)
   WHERE chat_id = ? AND user_id = ?
`;

const COUNT_PINS_SQL = `
  SELECT COUNT(*) AS pin_count, MAX(message_id = ?) AS already_pinned
    FROM chat_pins
   WHERE chat_id = ?
`;

const messageNotFound = () => new AppError('Message not found', 404, 'NOT_FOUND');

/** Same relative path format Dev 4 stores for resources. */
const toStoredPath = (file) =>
  path.relative(process.cwd(), file.path).replace(/\\/g, '/');

/** :mid from the URL -> positive whole number, or null when it can not exist. */
const parseMessageId = (rawId) => {
  const isWholeNumber = typeof rawId === 'string' && /^\d+$/.test(rawId);
  const value = isWholeNumber ? Number(rawId) : Number.NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

const findMessageRow = async (chatId, messageId) => {
  const rows = await safeQuery(FIND_MESSAGE_ROW_SQL, [messageId, chatId]);
  return rows.length > 0 ? rows[0] : null;
};

/** The finished "MSG" object for one message, as the given user sees it. */
const findMessageForViewer = async (chatId, messageId, viewerId) => {
  const rows = await safeQuery(
    `${MESSAGE_SELECT_SQL} WHERE msg.id = ? AND msg.chat_id = ?`,
    [messageId, chatId],
  );
  if (rows.length === 0) return null;

  const reactionsByMessage = await loadReactionsByMessage([messageId], viewerId);
  return toMessage(rows[0], {
    pinned: Boolean(Number(rows[0].is_pinned)),
    reactions: reactionsByMessage.get(messageId) || [],
  });
};

/** Runs `work(connection)` in one transaction; rolls back if it throws. */
const withTransaction = async (work) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback().catch(() => {}); // never hide the original error
    throw error;
  } finally {
    connection.release();
  }
};

/* ------------------------------ T45: send --------------------------------- */

/** "@sara.kim" in the text -> ['sara.kim']. E-mail addresses are ignored. */
const extractMentionedUsernames = (text) => {
  const usernames = new Set();
  const pattern = /(?:^|[^A-Za-z0-9._-])@([A-Za-z0-9][A-Za-z0-9._-]{1,49})/g;

  for (const match of text.matchAll(pattern)) {
    const username = match[1].replace(/[._-]+$/, '').toLowerCase();
    if (username.length > 0) usernames.add(username);
    if (usernames.size >= MAX_MENTIONS_PER_MESSAGE) break;
  }
  return [...usernames];
};

/** Mentioned people who are active members of this chat (never the sender). */
const findMentionedMembers = async (chatId, usernames, senderId) => {
  if (usernames.length === 0) return [];

  const placeholders = usernames.map(() => '?').join(', ');
  return safeQuery(
    `SELECT u.id, u.username
       FROM users u
      INNER JOIN chat_members m ON m.user_id = u.id AND m.chat_id = ?
      WHERE u.status = 'ACTIVE'
        AND u.id <> ?
        AND LOWER(u.username) IN (${placeholders})`,
    [chatId, senderId, ...usernames],
  );
};

/** Text is optional when a file is attached (messages.content is NOT NULL). */
const validateMessageContent = (rawContent, hasFile) => {
  if (rawContent !== undefined && rawContent !== null && typeof rawContent !== 'string') {
    throw validationError([{ field: 'content', message: 'content must be text' }]);
  }

  const text = (rawContent ?? '').trim();
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw validationError([
      {
        field: 'content',
        message: `content must be at most ${MAX_MESSAGE_LENGTH} characters`,
      },
    ]);
  }
  if (text.length === 0 && !hasFile) {
    throw validationError([
      { field: 'content', message: 'Write a message or attach a file' },
    ]);
  }
  return text;
};

/**
 * The message, the sender's read pointer and the CHAT_MENTION notifications
 * are written together: either all of them exist or none.
 * (Dev 1's createNotification() is not used because its db import does not
 * match config/db.js yet; the same INSERT is written here.)
 */
const insertMessageWithSideEffects = async ({ chat, sender, text, attachment, mentioned }) =>
  withTransaction(async (connection) => {
    const [result] = await connection.execute(INSERT_MESSAGE_SQL, [
      chat.id,
      sender.id,
      text,
      attachment,
    ]);
    const messageId = result.insertId;

    await connection.execute(MARK_SENDER_READ_SQL, [messageId, chat.id, sender.id]);

    if (mentioned.length > 0) {
      const displayName =
        [sender.first_name, sender.last_name].filter(Boolean).join(' ') ||
        sender.username;
      const title = `${displayName} mentioned you in ${chat.name}`.slice(0, 150);
      const body = (text || 'Shared a file').slice(0, 200);
      const actionUrl = `/chats/${chat.public_id}`;

      const rowsSql = mentioned.map(() => "(?, ?, 'CHAT_MENTION', ?, ?, ?)").join(', ');
      const rowsParams = mentioned.flatMap((user) => [
        user.id,
        sender.id,
        title,
        body,
        actionUrl,
      ]);
      await connection.execute(
        `INSERT INTO notifications (recipient_id, actor_id, type, title, body, action_url)
         VALUES ${rowsSql}`,
        rowsParams,
      );
    }

    return messageId;
  });

/**
 * T45: Send a message (members only).
 * @param {object} currentUser - req.user
 * @param {string} chatPublicId - :id from the URL
 * @param {{ content?: string, file?: object }} input - text and/or the multer file
 * @returns {Promise<object>} the new message ("MSG")
 */
export const sendMessage = async (currentUser, chatPublicId, { content, file } = {}) => {
  const text = validateMessageContent(content, Boolean(file));

  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  const mentioned = await findMentionedMembers(
    chat.id,
    extractMentionedUsernames(text),
    currentUser.id,
  );

  const messageId = await insertMessageWithSideEffects({
    chat,
    sender: currentUser,
    text,
    attachment: file ? toStoredPath(file) : null,
    mentioned,
  });

  return findMessageForViewer(chat.id, messageId, currentUser.id);
};

/* ------------------------------ T46: edit --------------------------------- */

/** Reaction emoji: a short text without spaces or control characters. */
const parseReaction = (rawReaction, details) => {
  const reaction = rawReaction;
  const isObject = reaction !== null && typeof reaction === 'object' && !Array.isArray(reaction);
  if (!isObject) {
    details.push({
      field: 'reaction',
      message: 'reaction must be { emoji, op } with op add or remove',
    });
    return undefined;
  }

  const emoji = typeof reaction.emoji === 'string' ? reaction.emoji.trim() : '';
  const codePoints = [...emoji].length;
  const emojiIsValid =
    codePoints >= 1 &&
    codePoints <= MAX_EMOJI_CODE_POINTS &&
    !/[\s\p{Cc}]/u.test(emoji);
  if (!emojiIsValid) {
    details.push({
      field: 'reaction.emoji',
      message: `emoji must be 1 to ${MAX_EMOJI_CODE_POINTS} characters without spaces`,
    });
  }
  if (!REACTION_OPERATIONS.includes(reaction.op)) {
    details.push({
      field: 'reaction.op',
      message: `op must be one of: ${REACTION_OPERATIONS.join(', ')}`,
    });
  }

  return emojiIsValid && REACTION_OPERATIONS.includes(reaction.op)
    ? { emoji, op: reaction.op }
    : undefined;
};

/** Every field is optional ("send only what changes"), one is required. */
const validateUpdateMessagePayload = (payload) => {
  const body = payload || {};
  const details = [];

  let content;
  if (body.content !== undefined) {
    if (typeof body.content !== 'string') {
      details.push({ field: 'content', message: 'content must be text' });
    } else if (body.content.trim().length > MAX_MESSAGE_LENGTH) {
      details.push({
        field: 'content',
        message: `content must be at most ${MAX_MESSAGE_LENGTH} characters`,
      });
    } else {
      content = body.content.trim();
    }
  }

  let pinned;
  if (body.pinned !== undefined) {
    if (typeof body.pinned === 'boolean') {
      pinned = body.pinned;
    } else {
      details.push({ field: 'pinned', message: 'pinned must be true or false' });
    }
  }

  const reaction =
    body.reaction === undefined ? undefined : parseReaction(body.reaction, details);

  const hasAnyField = [body.content, body.pinned, body.reaction].some(
    (value) => value !== undefined,
  );
  if (!hasAnyField) {
    details.push({ field: 'body', message: 'Send at least one field to change' });
  }

  if (details.length > 0) {
    throw validationError(details);
  }
  return { content, pinned, reaction };
};

/** A chat can hold only as many pins as T42 can list. */
const assertPinAllowed = async (chatId, messageId) => {
  const rows = await safeQuery(COUNT_PINS_SQL, [messageId, chatId]);
  const alreadyPinned = Boolean(Number(rows[0]?.already_pinned));
  const pinCount = Number(rows[0]?.pin_count || 0);

  if (!alreadyPinned && pinCount >= MAX_PINS_PER_CHAT) {
    throw validationError([
      {
        field: 'pinned',
        message: `A chat can have at most ${MAX_PINS_PER_CHAT} pinned messages`,
      },
    ]);
  }
};

/**
 * T46: Edit, pin or react (members only).
 *  - content: only the author may edit; is_edited is set when the text changes.
 *  - pinned: any member may pin or unpin.
 *  - reaction: any member adds or removes their own reaction.
 * All requested changes are written in one transaction.
 * @returns {Promise<object>} the updated message ("MSG")
 */
export const updateMessage = async (currentUser, chatPublicId, rawMessageId, payload) => {
  const changes = validateUpdateMessagePayload(payload);

  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  const messageId = parseMessageId(rawMessageId);
  const message = messageId ? await findMessageRow(chat.id, messageId) : null;
  if (!message || message.deleted_at) {
    throw messageNotFound();
  }

  if (changes.content !== undefined) {
    if (Number(message.sender_id) !== Number(currentUser.id)) {
      throw new AppError('You can only edit your own messages', 403, 'FORBIDDEN');
    }
    if (changes.content.length === 0 && !message.attachment_url) {
      throw validationError([
        { field: 'content', message: 'A message without a file can not be empty' },
      ]);
    }
  }
  if (changes.pinned === true) {
    await assertPinAllowed(chat.id, messageId);
  }

  await withTransaction(async (connection) => {
    if (changes.content !== undefined && changes.content !== message.content) {
      await connection.execute(
        'UPDATE messages SET content = ?, is_edited = TRUE WHERE id = ? AND chat_id = ?',
        [changes.content, messageId, chat.id],
      );
    }

    if (changes.pinned === true) {
      await connection.execute(
        'INSERT IGNORE INTO chat_pins (chat_id, message_id, pinned_by) VALUES (?, ?, ?)',
        [chat.id, messageId, currentUser.id],
      );
    } else if (changes.pinned === false) {
      await connection.execute(
        'DELETE FROM chat_pins WHERE chat_id = ? AND message_id = ?',
        [chat.id, messageId],
      );
    }

    if (changes.reaction?.op === 'add') {
      // IGNORE: reacting twice with the same emoji is not an error.
      await connection.execute(
        'INSERT IGNORE INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)',
        [messageId, currentUser.id, changes.reaction.emoji],
      );
    } else if (changes.reaction?.op === 'remove') {
      await connection.execute(
        'DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
        [messageId, currentUser.id, changes.reaction.emoji],
      );
    }
  });

  return findMessageForViewer(chat.id, messageId, currentUser.id);
};

/* ----------------------------- T47: delete -------------------------------- */

/**
 * T47: Delete own message (soft delete: deleted_at is set, the row stays so the
 * thread keeps its place). The message is also unpinned. Deleting a message
 * that is already deleted is not an error.
 * The attached file is kept on disk (the message can not be restored through
 * the API, but a cleanup job may remove old files later).
 * @returns {Promise<void>}
 */
export const deleteMessage = async (currentUser, chatPublicId, rawMessageId) => {
  const chat = await findChatForMember(currentUser.id, chatPublicId);
  if (!chat) {
    throw new AppError('Chat not found', 404, 'NOT_FOUND');
  }

  const messageId = parseMessageId(rawMessageId);
  const message = messageId ? await findMessageRow(chat.id, messageId) : null;
  if (!message) {
    throw messageNotFound();
  }
  if (Number(message.sender_id) !== Number(currentUser.id)) {
    throw new AppError('You can only delete your own messages', 403, 'FORBIDDEN');
  }
  if (message.deleted_at) return;

  await withTransaction(async (connection) => {
    await connection.execute(
      'UPDATE messages SET deleted_at = NOW() WHERE id = ? AND chat_id = ? AND deleted_at IS NULL',
      [messageId, chat.id],
    );
    await connection.execute(
      'DELETE FROM chat_pins WHERE chat_id = ? AND message_id = ?',
      [chat.id, messageId],
    );
  });
};