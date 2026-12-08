import AppError from "../utils/appError.js";
import * as discussionService from "../services/discussionService.js";

const parsePagination = (query) => {
  const errors = [];
  const parseInteger = (value, field, fallback) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value)) {
      errors.push({ field, message: "Must be a positive integer" });
      return fallback;
    }

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      errors.push({ field, message: "Must be a positive integer" });
      return fallback;
    }
    return parsed;
  };

  const page = parseInteger(query.page, "page", 1);
  const perPage = parseInteger(query.per_page, "per_page", 20);

  if (perPage > 100) {
    errors.push({ field: "per_page", message: "Must not exceed 100" });
  }
  if (Number.isSafeInteger(page) && Number.isSafeInteger(perPage) &&
      (page - 1) * perPage > Number.MAX_SAFE_INTEGER) {
    errors.push({ field: "page", message: "Page is too large" });
  }

  if (errors.length) {
    throw new AppError("Validation failed", 422, "VALIDATION_ERROR", errors);
  }

  return { page, perPage };
};

export const listDiscussions = async (req, res, next) => {
  try {
    const pagination = parsePagination(req.query);
    res.status(200).json(await discussionService.listDiscussions(pagination));
  } catch (error) {
    next(error);
  }
};

export const getDiscussion = async (req, res, next) => {
  try {
    res.status(200).json(await discussionService.getDiscussion(req.params.id));
  } catch (error) {
    next(error);
  }
};

export const createDiscussion = async (req, res, next) => {
  try {
    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
    const errors = [];
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const content =
      typeof body.content === "string" ? body.content.trim() : "";

    if (!title) {
      errors.push({ field: "title", message: "Title is required" });
    } else if ([...title].length > 255) {
      errors.push({ field: "title", message: "Must not exceed 255 characters" });
    }

    if (!content) {
      errors.push({ field: "content", message: "Content is required" });
    }

    if (errors.length) {
      throw new AppError("Validation failed", 422, "VALIDATION_ERROR", errors);
    }

    const discussion = await discussionService.createDiscussion({
      title,
      content,
      authorId: req.user.id,
    });
    res.status(201).json(discussion);
  } catch (error) {
    next(error);
  }
};

export const updateDiscussion = async (req, res, next) => {
  try {
    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
    const errors = [];
    const fields = {};
    const allowedFields = new Set([
      "title",
      "content",
      "is_pinned",
      "is_locked",
    ]);

    for (const field of Object.keys(body)) {
      if (!allowedFields.has(field)) {
        errors.push({ field, message: "Field cannot be updated" });
      }
    }

    if (Object.keys(body).length === 0) {
      errors.push({
        field: "body",
        message: "At least one editable field is required",
      });
    }

    if (Object.hasOwn(body, "title")) {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) {
        errors.push({ field: "title", message: "Title is required" });
      } else if ([...title].length > 255) {
        errors.push({
          field: "title",
          message: "Must not exceed 255 characters",
        });
      } else {
        fields.title = title;
      }
    }

    if (Object.hasOwn(body, "content")) {
      const content =
        typeof body.content === "string" ? body.content.trim() : "";
      if (!content) {
        errors.push({ field: "content", message: "Content is required" });
      } else {
        fields.content = content;
      }
    }

    for (const field of ["is_pinned", "is_locked"]) {
      if (Object.hasOwn(body, field)) {
        if (typeof body[field] !== "boolean") {
          errors.push({ field, message: "Must be a boolean" });
        } else {
          fields[field] = body[field];
        }
      }
    }

    if (errors.length) {
      throw new AppError("Validation failed", 422, "VALIDATION_ERROR", errors);
    }

    res
      .status(200)
      .json(
        await discussionService.updateDiscussion(
          req.params.id,
          fields,
          req.user,
        ),
      );
  } catch (error) {
    next(error);
  }
};

export const deleteDiscussion = async (req, res, next) => {
  try {
    await discussionService.deleteDiscussion(req.params.id, req.user);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
