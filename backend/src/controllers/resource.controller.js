import path from "node:path";
import * as resourceService from "../services/resourceService.js";
import {
  deleteLocalFile,
  generateSignedDownloadUrl,
} from "../utils/storage.js";
import AppError from "../utils/appError.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Sends any error (sync or async) to Express's error handler: no try/catch in every handler. */
const wrap = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

/** Same as wrap, and also deletes the just-uploaded file if the request fails (no orphan files). */
const withUploadCleanup = (handler) =>
  wrap(async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      await deleteLocalFile(req.file?.path);
      throw err;
    }
  });

const fail = (details) => {
  throw new AppError("Validation failed", 422, "VALIDATION_ERROR", details);
};

const can = (user, ...slugs) =>
  slugs.some((slug) => user?.permissions?.includes(slug));

// Accepts a UUID (public_id) or a number; rejects anything strange before it reaches the database
const ID_PATTERN = /^[A-Za-z0-9-]{1,36}$/;
const getId = (req) => {
  const { id } = req.params;
  if (!ID_PATTERN.test(id))
    fail([{ field: "id", message: "Invalid resource id" }]);
  return id;
};

// "Docs, API" or ["Docs","API"] -> ["Docs","API"] (trimmed, no duplicates)
const parseTags = (value) => {
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : String(value).split(",");
  const unique = new Map();
  for (const raw of list) {
    const name = String(raw).trim();
    if (name && !unique.has(name.toLowerCase()))
      unique.set(name.toLowerCase(), name);
  }
  return [...unique.values()];
};

const parseBoolean = (value) => {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  const text = String(value).toLowerCase();
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return null; // invalid
};
// Http url checker  
const toHttpUrl = (value) => {
  try {
    const url = new URL(String(value));
    if (["http:", "https:"].includes(url.protocol) && url.href.length <= 2048)
      return url.href;
  } catch {
    /* falls through */
  }
  return null;
};

/**
 * Whitelist: only these fields can come from the client.
 * Anything else in req.body (file_url, download_count, uploaded_by, id, ...) is ignored,
 * which stops "mass assignment" attacks.
