import { isValidObjectId } from "mongoose";
import { Notification } from "../models/notification.model.js";
import { successResponse, errorResponse } from "../utils/response.util.js";

import { inputErrorStatus } from "../utils/inputError.util.js";
// Helper function to create notification internally from other controllers
export const createNotificationInternal = async ({
  hospitalId,
  recipientId,
  senderId = null,
  type = "other",
  title,
  message,
  relatedId = null,
}) => {
  try {
    if (!hospitalId || !recipientId || !title || !message) {
      console.warn("createNotificationInternal: Thiếu thông tin bắt buộc.");
      return null;
    }

    // Loại chưa khai báo trong enum: vẫn giao thông báo (loại "other") thay vì mất im lặng.
    const knownTypes = Notification.schema.path("type").enumValues;
    if (!knownTypes.includes(type)) {
      console.warn(`createNotificationInternal: loại "${type}" chưa có trong enum, lưu thành "other".`);
      type = "other";
    }

    const notification = new Notification({
      hospitalId,
      recipientId,
      senderId,
      type,
      title,
      message,
      relatedId,
    });

    await notification.save();
    return notification;
  } catch (error) {
    console.error("Lỗi khi tạo thông báo nội bộ:", error);
    return null;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// NT-01: Lấy danh sách thông báo của người dùng
// GET /api/v1/notifications
// @access Private (All users)
// ─────────────────────────────────────────────────────────────────────────────
export const getNotifications = async (req, res) => {
  try {
    const recipientId = req.user.id;
    const { unreadOnly } = req.query;

    const filter = { recipientId };
    if (unreadOnly === "true") {
      filter.isRead = false;
    }

    const [notifications, unreadCount] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .limit(50) // limit to recent 50
        .lean(),
      Notification.countDocuments({ recipientId, isRead: false }),
    ]);

    return successResponse(res, { notifications, unreadCount }, "Lấy danh sách thông báo thành công.");
  } catch (error) {
    console.error("Lỗi getNotifications:", error);
    return errorResponse(res, "Lỗi máy chủ.", inputErrorStatus(res, error));
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// NT-02: Đánh dấu một thông báo là đã đọc
// PUT /api/v1/notifications/:id/read
// @access Private (All users)
// ─────────────────────────────────────────────────────────────────────────────
export const markAsRead = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return errorResponse(res, "ID thông báo không hợp lệ.", 400);
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return errorResponse(res, "Không tìm thấy thông báo.", 404);
    }

    // Ownership check
    if (notification.recipientId.toString() !== req.user.id.toString()) {
      return errorResponse(res, "Không có quyền chỉnh sửa thông báo này.", 403);
    }

    notification.isRead = true;
    await notification.save();

    return successResponse(res, { notification }, "Đã đánh dấu thông báo là đã đọc.");
  } catch (error) {
    console.error("Lỗi markAsRead:", error);
    return errorResponse(res, "Lỗi máy chủ.", inputErrorStatus(res, error));
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// NT-03: Đánh dấu tất cả thông báo là đã đọc
// PUT /api/v1/notifications/read-all
// @access Private (All users)
// ─────────────────────────────────────────────────────────────────────────────
export const markAllAsRead = async (req, res) => {
  try {
    const recipientId = req.user.id;

    await Notification.updateMany({ recipientId, isRead: false }, { isRead: true });

    return successResponse(res, null, "Đã đánh dấu toàn bộ thông báo là đã đọc.");
  } catch (error) {
    console.error("Lỗi markAllAsRead:", error);
    return errorResponse(res, "Lỗi máy chủ.", inputErrorStatus(res, error));
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// NT-04 — J.4 Mobile Push Notification (FCM)
// PUT /api/v1/notifications/fcm-token
// @access Private (All users)
// ─────────────────────────────────────────────────────────────────────────────
export const updateFcmToken = async (req, res) => {
  try {
    const { fcmToken } = req.body;
    if (!fcmToken) {
      return errorResponse(res, "Thiếu fcmToken.", 400);
    }

    const { User } = await import("../models/user.model.js");
    await User.findByIdAndUpdate(req.user.id, {
      "profile.fcmToken": fcmToken
    });

    return successResponse(res, null, "Cập nhật FCM token thành công.");
  } catch (error) {
    console.error("Lỗi updateFcmToken:", error);
    return errorResponse(res, "Lỗi máy chủ.", inputErrorStatus(res, error));
  }
};

/**
 * Giả lập hoặc gọi Firebase Cloud Messaging API gửi Push Notification
 */
export const sendFcmPushNotification = async (fcmToken, title, body, data = {}) => {
  if (!fcmToken) return false;
  try {
    // Log mô phỏng gửi Push Notification tới React Native mobile app
    console.log(`📱 [FCM Push] Sent to token: ${fcmToken.slice(0, 10)}... | Title: "${title}" | Body: "${body}"`);
    return true;
  } catch (err) {
    console.error("Lỗi gửi FCM push:", err.message);
    return false;
  }
};

