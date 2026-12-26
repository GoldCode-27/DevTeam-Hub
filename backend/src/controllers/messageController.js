import * as messageService from "../services/messageService.js";

// Create a new chat message
export const createMessage = async (req, res, next) => {
  try {
    const { chat_id, content } = req.body;

    // Validate request body
    if (!chat_id || typeof chat_id !== "string") {
      return res.status(400).json({
        success: false,
        message: "Valid chat_id is required"
      });
    }

    if (!content || typeof content !== "string" || !content.trim()) {
      return res.status(400).json({
        success: false,
        message: "Message content is required"
      });
    }

    // Create message for authenticated user
    const message = await messageService.createMessage({
      chatId: chat_id,
      userId: req.user.id,
      content
    });

    return res.status(201).json({
      success: true,
      message: "Message created successfully",
      data: message
    });
  } catch (error) {
    next(error);
  }
};