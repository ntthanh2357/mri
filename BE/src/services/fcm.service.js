import { getApps } from "firebase-admin";
import { getMessaging } from "firebase-admin/messaging";
import "../config/firebase.js";

const isFirebaseReady = () => getApps().length > 0;

/**
 * Gửi Push Notification qua FCM đến thiết bị di động
 * @param {string|string[]} targetTokens - Token hoặc danh sách FCM tokens
 * @param {object} payload - { title, body, data }
 */
export const sendFcmNotification = async (targetTokens, { title, body, data = {} }) => {
  const tokens = Array.isArray(targetTokens)
    ? targetTokens.filter(t => typeof t === 'string' && t.trim() !== '')
    : (typeof targetTokens === 'string' && targetTokens.trim() !== '' ? [targetTokens] : []);

  if (tokens.length === 0) {
    return { successCount: 0, failureCount: 0, message: "Không có FCM token hợp lệ." };
  }

  // Chế độ MOCK nếu chưa có Firebase Credentials thực tế
  if (!isFirebaseReady()) {
    console.log(`📱 [FCM MOCK PUSH] Gửi tới ${tokens.length} thiết bị (tiêu đề: ${title})`);
    return { successCount: tokens.length, failureCount: 0, mode: "mock" };
  }

  try {
    const message = {
      notification: { title, body },
      data: Object.keys(data).reduce((acc, key) => {
        acc[key] = String(data[key]);
        return acc;
      }, {}),
    };

    const messaging = getMessaging();
    if (tokens.length === 1) {
      const response = await messaging.send({
        token: tokens[0],
        ...message
      });
      return { successCount: 1, failureCount: 0, responseId: response };
    } else {
      const response = await messaging.sendEachForMulticast({
        tokens,
        ...message
      });
      return {
        successCount: response.successCount,
        failureCount: response.failureCount,
        responses: response.responses
      };
    }
  } catch (err) {
    console.error("❌ Lỗi gửi Push Notification qua FCM:", err.message);
    return { successCount: 0, failureCount: tokens.length, error: err.message };
  }
};

export default { sendFcmNotification };
