import AppError from "../utils/appError.js";
import * as commentService from "../services/commentService.js";

// function to parse and validate comment input
const parseComment = (body) => {
  const errors = [];
  // Ensure body is an object and not an array
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const allowedFields = new Set(["type", "target", "content", "parent_id"]);

  for (const field of Object.keys(input)) {
    if (!allowedFields.has(field)) {
      errors.push({ field, message: "Field is not supported" });
    }
  }

  const type = input.type;
  if (!["discussion", "task"].includes(type)) {
    errors.push({ field: "type", message: 'Must be "discussion" or "task"' });
  }

  const target = typeof input.target === "string" ? input.target.trim() : "";
  if (!target) {
    errors.push({ field: "target", message: "Target is required" });
  }

  const content =
    typeof input.content === "string" ? input.content.trim() : "";
  if (!content) {
    errors.push({ field: "content", message: "Content is required" });
  }

  let parentId = null;
  // Validate parent_id based on type
  if (type === "discussion" && input.parent_id !== undefined && input.parent_id !== null) {
    if (!Number.isSafeInteger(input.parent_id) || input.parent_id < 1) {
      errors.push({
        field: "parent_id",
        message: "Must be a positive integer or null",
      });
    } else {
      parentId = input.parent_id;
    }
  } else if (
    type === "task" &&
    input.parent_id !== undefined &&
    input.parent_id !== null
  ) {
    errors.push({
      field: "parent_id",
      message: "Task comments cannot have a parent",
    });
  }

  if (errors.length) {
    throw new AppError("Validation failed", 422, "VALIDATION_ERROR", errors);
  }

  return { type, target, content, parentId };
};

// function to create comment
export const createComment = async (req, res, next) => {
  try {
    const comment = await commentService.createComment({
      ...parseComment(req.body),
      authorId: req.user.id,
    });
    res.status(201).json(comment);
  } catch (error) {
    next(error);
  }
};

export const editComment = async (req, res, next) => {
  try {
    const type = req.query.type;
    if (type !== "discussion" && type !== "task") {
      throw new AppError(
        "Comment type must be discussion or task",
        422,
        "VALIDATION_ERROR",
        [{ field: "type", message: 'Must be "discussion" or "task"' }],
      );
    }

    const rawId = req.params.id;
    const commentId = Number(rawId);
    if (
      !/^\d+$/.test(rawId) ||
      !Number.isSafeInteger(commentId) ||
      commentId < 1
    ) {
      throw new AppError("Comment not found", 404, "NOT_FOUND");
    }

    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
    const errors = [];
    for (const field of Object.keys(body)) {
      if (field !== "content") {
        errors.push({ field, message: "Field cannot be updated" });
      }
    }

    const content =
      typeof body.content === "string" ? body.content.trim() : "";
    if (!content) {
      errors.push({ field: "content", message: "Content is required" });
    }
    if (errors.length) {
      throw new AppError("Validation failed", 422, "VALIDATION_ERROR", errors);
    }

    res
      .status(200)
      .json(
        await commentService.editComment({
          commentId,
          type,
          content,
          authorId: req.user.id,
        }),
      );
  } catch (error) {
    next(error);
  }
};

export const deleteComment = async (req, res, next) => {
  try {
    const type = req.query.type;
    if (type !== "discussion" && type !== "task") {
      throw new AppError(
        "Comment type must be discussion or task",
        422,
        "VALIDATION_ERROR",
        [{ field: "type", message: 'Must be "discussion" or "task"' }],
      );
    }

    const rawId = req.params.id;
    const commentId = Number(rawId);
    if (
      !/^\d+$/.test(rawId) ||
      !Number.isSafeInteger(commentId) ||
      commentId < 1
    ) {
      throw new AppError("Comment not found", 404, "NOT_FOUND");
    }

    await commentService.deleteComment({
      commentId,
      type,
      user: req.user,
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
