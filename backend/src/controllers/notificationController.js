
import * as notificationService from "../services/notificationService.js";
// Get notifications for the authenticated user
export const getNotifications = async (req, res, next) => {
  try {
    const { is_read } = req.query;

    let isRead = null;

    if (is_read !== undefined) {
      if (is_read !== "true" && is_read !== "false") {
        return res.status(400).json({
          success: false,
          message: "is_read must be true or false"
        });
      }

      isRead = is_read === "true";
    }

    const result = await notificationService.getUserNotifications(req.user.id, isRead);

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

// Mark notifications as read and/or sound alert played for the authenticated user
export const markNotifications = async (req, res, next) => {
  try {
    const {
      ids = [],
      all = false,
      is_read = true,
      sound_alert_played = true
    } = req.body;

    if (typeof all !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "all must be a boolean"
      });
    }

    if (!Array.isArray(ids)) {
      return res.status(400).json({
        success: false,
        message: "ids must be an array"
      });
    }

    if (ids.some(id => !Number.isInteger(id) || id <= 0)) {
      return res.status(400).json({
        success: false,
        message: "ids must contain positive integer notification IDs"
      });
    }

    if (typeof is_read !== "boolean" ||
        typeof sound_alert_played !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "is_read and sound_alert_played must be booleans"
      });
    }

    if (!all && ids.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Provide notification IDs or set all to true"
      });
    }

    const result = await notificationService.markUserNotifications({
      userId: req.user.id,
      ids,
      all,
      is_read,
      sound_alert_played
    });

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};