
import { getUserNotifications } from "../services/notificationService.js";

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

    const result = await getUserNotifications(req.user.id, isRead);

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};
