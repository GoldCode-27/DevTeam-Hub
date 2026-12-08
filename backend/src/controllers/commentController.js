import AppError from "../utils/appError.js";
import * as commentService from "../services/commentService.js";

const parseComment = (body) => {
  const errors = [];
  const input =
    body && typeof body === "object" && !Array.isArray(body) ? body : {};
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
