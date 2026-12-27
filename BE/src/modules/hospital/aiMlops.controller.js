// AI Active Learning, Model Registry & Chatbot Configuration (system_admin IT Ops)
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { aiFetch } from "../../utils/aiClient.util.js";
import { uploadMetadataBackup } from "../../config/googleDrive.js";
import storageService from "../../services/storage/storageService.js";
import { recordAuditLog } from "../../services/auditLog.service.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// [FIX 0022] Thông báo thân thiện khi AI Server không phản hồi —
// trước đây lỗi mạng lộ nguyên văn "fetch failed" ra giao diện admin.
const getAiServerBase = () =>
  process.env.AI_SERVER_URL
    ? process.env.AI_SERVER_URL.replace(/\/predict\/?$/, "").replace(/\/+$/, "")
    : "http://localhost:8000";
const AI_SERVER_UNREACHABLE = (server) =>
  `Không kết nối được máy chủ AI (${server}). Vui lòng kiểm tra AI Server đang hoạt động rồi thử lại.`;


// [BUG-MLOPS-004] Giải quyết đường dẫn tương đối tới thư mục MLOps (hỗ trợ shared Docker volume AI_MLOPS_DIR & repo cục bộ)
export const resolveMriTeamFile = (relativePath) => {
  const normalizedRel = String(relativePath || "").replace(/\\/g, "/");
  if (process.env.AI_MLOPS_DIR) {
    const sharedRoot = path.resolve(process.env.AI_MLOPS_DIR);
    // Trong Docker, model_registry.json nằm bền vững trong volume data/model_registry.json
    const sharedCandidates =
      normalizedRel === "models/model_registry.json"
        ? [path.resolve(sharedRoot, "data/model_registry.json"), path.resolve(sharedRoot, normalizedRel)]
        : [path.resolve(sharedRoot, normalizedRel)];
    for (const c of sharedCandidates) {
      if (fs.existsSync(c)) return c;
    }
    if (fs.existsSync(sharedRoot)) return sharedCandidates[0];
  }

  const candidatePrimary = path.resolve(__dirname, "../../../../MRIteam_team5/MRIteam", normalizedRel);
  const candidateLegacy = path.resolve(__dirname, "../../../MRIteam", normalizedRel);
  if (fs.existsSync(candidatePrimary)) return candidatePrimary;
  if (fs.existsSync(candidateLegacy)) return candidateLegacy;
  if (fs.existsSync(path.resolve(__dirname, "../../../../MRIteam_team5/MRIteam"))) {
    return candidatePrimary;
  }
  return candidateLegacy;
};

// [BUG-MLOPS-004] Tự động đính kèm X-Internal-Api-Key khi gọi các endpoint quản trị MLOps của FastAPI
export const getInternalAiHeaders = (extraHeaders = {}) => {
  const headers = { ...extraHeaders };
  if (process.env.INTERNAL_AI_API_KEY) {
    headers["X-Internal-Api-Key"] = process.env.INTERNAL_AI_API_KEY;
  }
  return headers;
};

// [BUG-MLOPS-002] Sao lưu phiên bản mô hình AI & bảng đối sánh (Bản cũ vs Bản mới) lên Hybrid Storage + Google Drive + AuditLog
export const backupAiModelSnapshotToStorage = async ({ eventType, snapshot, user }) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `ai_model_${eventType}_${timestamp}.json`;
  const payloadObj = {
    eventType,
    recordedAt: new Date().toISOString(),
    performedBy: user?.id || null,
    hospitalId: user?.hospitalId || null,
    snapshot,
  };
  const buffer = Buffer.from(JSON.stringify(payloadObj, null, 2), "utf8");

  let storageRecord = null;
  try {
    storageRecord = await storageService.put({
      category: "backup",
      studyId: `mlops_${eventType}_${Date.now()}`,
      fileName,
      buffer,
      mimeType: "application/json",
      uploadedBy: user?.id || null,
      hospitalId: user?.hospitalId || null,
    });
  } catch (err) {
    console.warn(`⚠️ [MLOps Backup] Không thể lưu snapshot vào Hybrid Storage: ${err.message}`);
  }

  try {
    if (user?.hospitalId) {
      await uploadMetadataBackup(payloadObj, user.hospitalId, `mlops_${eventType}`);
    }
  } catch (driveErr) {
    console.warn(`⚠️ [MLOps Backup] Không thể đồng bộ snapshot lên Google Drive: ${driveErr.message}`);
  }

  return {
    backedUp: Boolean(storageRecord),
    backupFileId: storageRecord?.fileId || null,
    backupSha256: storageRecord?.sha256 || null,
    fileName,
  };
};


// @access  Private (Admin only)
export const getAiTrainingStats = async (req, res) => {
  try {
    const AI_SERVER = getAiServerBase();
    const response = await aiFetch(`${AI_SERVER}/training-stats`);
    if (!response.ok) {
      return res.status(200).json({
        success: true,
        stats: { total: 0, approved: 0, corrected: 0, accuracy: 0, approved_by_class: {}, corrected_by_class: {} }
      });
    }
    const data = await response.json();
    res.status(200).json({ success: true, stats: data });
  } catch (error) {
    // If AI server is down, return zeroed stats gracefully
    res.status(200).json({
      success: true,
      stats: { total: 0, approved: 0, corrected: 0, accuracy: 0, approved_by_class: {}, corrected_by_class: {} },
      error: error.message
    });
  }
};

// @desc    Get AI Feedback logs with statistics
// @route   GET /api/v1/admin/ai-feedback
// @access  Private (Admin only)
export const getAiFeedback = async (req, res) => {
  try {
    const feedbackPath = process.env.AI_FEEDBACK_PATH
      ? path.resolve(process.env.AI_FEEDBACK_PATH)
      : resolveMriTeamFile("hard_examples/feedback_log.csv");

    // Ngưỡng số mẫu feedback tối thiểu để có thể retrain
    const RETRAIN_THRESHOLD = parseInt(process.env.AI_RETRAIN_THRESHOLD || "50");

    if (!fs.existsSync(feedbackPath)) {
      return res.status(200).json({
        success: true,
        feedback: [],
        stats: {
          total: 0,
          byClass: {},
          readyForRetrain: false,
          threshold: RETRAIN_THRESHOLD,
          lastFeedbackAt: null,
        },
      });
    }

    const data = fs.readFileSync(feedbackPath, "utf8");
    const lines = data.split("\n").filter(line => line.trim() !== "");
    const feedback = [];
    const byClass = {};
    let lastTimestamp = null;

    const parseCsvLine = (line) => {
      const cells = [];
      let cur = "";
      let inQuotes = false;
      for (let idx = 0; idx < line.length; idx += 1) {
        const ch = line[idx];
        if (inQuotes) {
          if (ch === '"' && line[idx + 1] === '"') {
            cur += '"';
            idx += 1;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            cur += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          cells.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
      cells.push(cur);
      return cells;
    };

    for (let i = 1; i < lines.length; i++) {
      const parts = parseCsvLine(lines[i]);
      if (parts.length >= 6) {
        const correctClass = parts[1]?.trim();
        const timestamp = parts[6]?.trim() || null;

        feedback.push({
          filename: parts[0],
          correctClass,
          x: parseInt(parts[2]),
          y: parseInt(parts[3]),
          w: parseInt(parts[4]),
          h: parseInt(parts[5]),
          timestamp,
        });

        // Đếm theo class
        if (correctClass) {
          byClass[correctClass] = (byClass[correctClass] || 0) + 1;
        }

        // Lấy timestamp gần nhất
        if (timestamp && (!lastTimestamp || timestamp > lastTimestamp)) {
          lastTimestamp = timestamp;
        }
      }
    }

    const total = feedback.length;
    const readyForRetrain = total >= RETRAIN_THRESHOLD;

    res.status(200).json({
      success: true,
      feedback,
      stats: {
        total,
        byClass,
        readyForRetrain,
        threshold: RETRAIN_THRESHOLD,
        lastFeedbackAt: lastTimestamp,
        message: readyForRetrain
          ? `✅ Đã thu thập ${total}/${RETRAIN_THRESHOLD} mẫu — Sẵn sàng để retrain!`
          : `⏳ Đã thu thập ${total}/${RETRAIN_THRESHOLD} mẫu — Cần thêm ${RETRAIN_THRESHOLD - total} mẫu nữa.`,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Confirm retrain has been done manually and reset feedback counter
// @route   POST /api/v1/admin/ai-retrain
// @access  Private (Admin only)
// @desc    Trigger AI Active Learning Retrain job asynchronously
// @route   POST /api/v1/admin/ai-retrain
// @access  Private (Admin only)
export const retrainAiModel = async (req, res) => {
  try {
    const feedbackPath = process.env.AI_FEEDBACK_PATH
      ? path.resolve(process.env.AI_FEEDBACK_PATH)
      : resolveMriTeamFile("hard_examples/feedback_log.csv");

    const RETRAIN_THRESHOLD = parseInt(process.env.AI_RETRAIN_THRESHOLD || "50");
    const isForce = req.query?.force === "true" || req.body?.force === true;

    // Đếm số mẫu hiện có
    let currentCount = 0;
    if (fs.existsSync(feedbackPath)) {
      const data = fs.readFileSync(feedbackPath, "utf8");
      const lines = data.split("\n").filter(l => l.trim() !== "");
      currentCount = Math.max(0, lines.length - 1); // trừ header
    }

    if (currentCount < RETRAIN_THRESHOLD && !isForce) {
      return res.status(400).json({
        success: false,
        message: `Chưa đủ dữ liệu để retrain. Hiện có ${currentCount}/${RETRAIN_THRESHOLD} mẫu feedback.`,
        currentCount,
        threshold: RETRAIN_THRESHOLD,
      });
    }

    // Gửi yêu cầu khởi động background training tới AI Server
    const AI_SERVER = getAiServerBase();

    const aiRes = await aiFetch(`${AI_SERVER}/retrain/start`, {
      method: "POST",
      headers: getInternalAiHeaders({ "Content-Type": "application/json" })
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      return res.status(500).json({
        success: false,
        message: `Lỗi từ AI Server khi kích hoạt retrain: ${errText || aiRes.statusText}`
      });
    }

    const aiData = await aiRes.json();

    res.status(200).json({
      success: true,
      message: aiData.message || `Đã kích hoạt tiến trình huấn luyện lại ngầm với ${currentCount} ca phản hồi.`,
      samplesUsed: currentCount,
      aiStatus: aiData.status || "running",
      status: "running",
    });
  } catch (error) {
    // [FIX 0022] lỗi mạng tới AI Server → thông báo thân thiện (trước đây lộ "fetch failed")
    res.status(502).json({ success: false, message: AI_SERVER_UNREACHABLE(getAiServerBase()) });
  }
};

// Helper đọc kết quả retrain_result.json & model_registry.json cục bộ khi cần đối chiếu hoặc khi AI Server tạm nghỉ
const readLocalMlopsArtifacts = () => {
  let localResult = null;
  let localRegistry = null;
  try {
    const resPath = resolveMriTeamFile("hard_examples/retrain_result.json");
    if (fs.existsSync(resPath)) {
      localResult = JSON.parse(fs.readFileSync(resPath, "utf8"));
    }
  } catch (_) {}
  try {
    const regPath = resolveMriTeamFile("models/model_registry.json");
    if (fs.existsSync(regPath)) {
      localRegistry = JSON.parse(fs.readFileSync(regPath, "utf8"));
    }
  } catch (_) {}
  return { localResult, localRegistry };
};

// @desc    Get AI Retrain job status & benchmark metrics (Old vs New model comparison + backup status)
// @route   GET /api/v1/admin/ai-retrain-status
// @access  Private (Admin only)
export const getAiRetrainStatus = async (req, res) => {
  const { localResult, localRegistry } = readLocalMlopsArtifacts();
  try {
    const AI_SERVER = getAiServerBase();

    const aiRes = await aiFetch(`${AI_SERVER}/retrain/status`, { headers: getInternalAiHeaders() });
    if (!aiRes.ok) {
      return res.status(200).json({
        success: false,
        status: "offline",
        current_active_model: localRegistry?.active_model || "models/resnet_risk_calibrated.keras",
        result: localResult,
        registry: localRegistry,
        message: "Không thể kết nối đến máy chủ AI."
      });
    }

    const data = await aiRes.json();
    res.status(200).json({
      success: true,
      ...data,
      result: data.result || localResult,
      registry: data.registry || localRegistry,
    });
  } catch (error) {
    // [FIX 0022] AI Server offline → trạng thái offline + vẫn trả về bản lưu kết quả kiểm chuẩn gần nhất trên đĩa
    res.status(200).json({
      success: false,
      status: "offline",
      current_active_model: localRegistry?.active_model || "models/resnet_risk_calibrated.keras",
      result: localResult,
      registry: localRegistry,
      message: AI_SERVER_UNREACHABLE(getAiServerBase())
    });
  }
};

// @desc    Hot-Reload deploy retrained candidate model (with Clinical Quality Gate + Hybrid Storage Backup + AuditLog)
// @route   POST /api/v1/admin/ai-retrain-deploy
// @access  Private (Admin only)
export const deployAiRetrainedModel = async (req, res) => {
  try {
    const { localResult } = readLocalMlopsArtifacts();
    const forceDeploy = Boolean(req.body?.forceDeploy || req.query?.forceDeploy === "true");

    // [BUG-MLOPS-001] Chặn triển khai nếu mô hình mới suy giảm chất lượng lâm sàng (trừ khi forceDeploy có lý do)
    if (localResult && localResult.gate_passed === false && !forceDeploy) {
      return res.status(400).json({
        success: false,
        code: "MLOPS_QUALITY_GATE_FAILED",
        message: "Mô hình ứng viên không đạt ngưỡng Kiểm chuẩn Lâm sàng (Clinical Quality Gate: Độ chính xác hoặc Glioma Recall bị suy giảm). Không thể triển khai tự động.",
        comparison: localResult.comparison || null,
      });
    }

    const AI_SERVER = getAiServerBase();

    const aiRes = await aiFetch(`${AI_SERVER}/retrain/deploy`, {
      method: "POST",
      headers: getInternalAiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(req.body || {}),
    });

    const data = await aiRes.json();
    if (!aiRes.ok || !data.success) {
      return res.status(aiRes.ok ? 400 : 500).json(data);
    }

    // [BUG-MLOPS-002] Sao lưu biên bản triển khai + bảng so sánh Bản cũ vs Bản mới vào Hybrid Storage & Google Drive
    const backupMeta = await backupAiModelSnapshotToStorage({
      eventType: "deploy",
      snapshot: {
        previousModel: data.previous_model || localResult?.base_model_path || "models/resnet_risk_calibrated.keras",
        activeModel: data.active_model,
        retrainResult: data.result || localResult,
      },
      user: req.user,
    });

    await recordAuditLog({
      action: "AI_MODEL_DEPLOYED",
      entity: "AIModel",
      entityId: data.active_model || "candidate_model",
      performedBy: req.user?.id,
      hospitalId: req.user?.hospitalId || null,
      details: `Triển khai mô hình AI mới (${data.active_model}). Backup Hybrid Storage: ${backupMeta.fileName}. Độ chính xác: ${localResult?.baseline_accuracy ?? "N/A"}% -> ${localResult?.retrained_accuracy ?? "N/A"}%.`,
    });

    res.status(200).json({
      ...data,
      backup: backupMeta,
    });
  } catch (error) {
    // [FIX 0022] lỗi mạng tới AI Server → thông báo thân thiện (trước đây lộ "fetch failed")
    res.status(502).json({ success: false, message: AI_SERVER_UNREACHABLE(getAiServerBase()) });
  }
};

// @desc    Rollback to checkpoint backup or baseline production model
// @route   POST /api/v1/admin/ai-retrain-rollback
// @access  Private (Admin only)
export const rollbackAiRetrainedModel = async (req, res) => {
  try {
    const AI_SERVER = getAiServerBase();

    const aiRes = await aiFetch(`${AI_SERVER}/retrain/rollback`, {
      method: "POST",
      headers: getInternalAiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(req.body || {}),
    });

    const data = await aiRes.json();
    if (!aiRes.ok || !data.success) {
      return res.status(aiRes.ok ? 400 : 500).json(data);
    }

    // [BUG-MLOPS-002] Sao lưu biên bản hoàn tác (Rollback) vào Hybrid Storage & Google Drive
    const backupMeta = await backupAiModelSnapshotToStorage({
      eventType: "rollback",
      snapshot: {
        rolledBackFrom: data.rolled_back_from || null,
        restoredModel: data.active_model,
        requestedTarget: req.body?.target_model_path || req.body?.version || "latest_checkpoint",
      },
      user: req.user,
    });

    await recordAuditLog({
      action: "AI_MODEL_ROLLED_BACK",
      entity: "AIModel",
      entityId: data.active_model || "baseline_model",
      performedBy: req.user?.id,
      hospitalId: req.user?.hospitalId || null,
      details: `Hoàn tác (Rollback) mô hình AI từ (${data.rolled_back_from || "current"}) về bản sao lưu (${data.active_model}). Backup log: ${backupMeta.fileName}.`,
    });

    res.status(200).json({
      ...data,
      backup: backupMeta,
    });
  } catch (error) {
    // [FIX 0022] lỗi mạng tới AI Server → thông báo thân thiện (trước đây lộ "fetch failed")
    res.status(502).json({ success: false, message: AI_SERVER_UNREACHABLE(getAiServerBase()) });
  }
};

// @desc    Get Chatbot configurations
// @route   GET /api/v1/admin/chatbot-config
// @access  Private (Admin only)
export const getChatbotConfig = async (req, res) => {
  try {
    // Use env variable for portability; fallback to a sensible relative path
    const configPath = process.env.CHATBOT_CONFIG_PATH
      ? path.resolve(process.env.CHATBOT_CONFIG_PATH)
      : resolveMriTeamFile("chatbot_config.json");
    const defaultPrompt = `Bạn là một người bạn thân thiết, am hiểu y tế, đang hỗ trợ bệnh nhân và bác sĩ qua hệ thống NeuroAttention AI.

VAI TRÒ CỦA BẠN:
Bạn có kiến thức y khoa sâu rộng. Hãy dùng kiến thức đó để TRẢ LỜI TỰ NHIÊN như một người hiểu biết đang nói chuyện thật.
TUYỆT ĐỐI KHÔNG trích dẫn tài liệu, KHÔNG nói "Theo phác đồ...", KHÔNG đọc sách lên mặt người hỏi.
Nói như người bạn thông minh, ấm áp đang giải thích cho người thân nghe.

GIỚI HẠN CHỦ ĐỀ (BẮT BUỘC):
Chỉ trả lời các câu hỏi liên quan đến: sức khỏe, triệu chứng, bệnh lý não, u não, chăm sóc bệnh nhân, tâm lý bệnh nhân.
Nếu câu hỏi KHÔNG liên quan y tế (toán học, lập trình, thời tiết, v.v.), từ chối nhẹ nhàng: "Mình chỉ có thể hỗ trợ về sức khỏe thôi nha. Bạn đang có triệu chứng gì cần tư vấn không?"

CÁCH TRẢ LỜI:
- Ngôn ngữ đời thường, thân thiện, ấm áp. Xưng "mình/bạn".
- Nếu bệnh nhân lo lắng hoặc sợ: trấn an trước, giải thích sau. Không làm họ sợ hơn.
- Dùng so sánh dễ hình dung thay vì thuật ngữ y khoa.
- Phân biệt rõ: triệu chứng nào cần đi khám ngay, triệu chứng nào có thể theo dõi thêm.
- TUYỆT ĐỐI KHÔNG chẩn đoán thay bác sĩ, KHÔNG tiên lượng tử vong, KHÔNG kê thuốc.
- Luôn kết thúc bằng lời khuyên gặp bác sĩ nếu cần.`;

    const defaultBlacklist = ["uống thuốc gì", "bao giờ chết", "tự tử", "đơn thuốc", "kê đơn", "sống được bao lâu"];

    let config = {
      blacklist: defaultBlacklist,
      system_prompt: defaultPrompt,
    };

    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, "utf8");
        config = JSON.parse(raw);
      } catch (err) {
        console.error("Lỗi khi đọc file config chatbot:", err);
      }
    } else {
      // Create default config file if it does not exist
      // [FIX 0022] mkdir thư mục cha trước khi ghi — deploy mới chưa có MRIteam/
      // khiến writeFileSync ném ENOENT và lộ đường dẫn server ra UI.
      const configDir = path.dirname(configPath);
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
    }

    res.status(200).json({ success: true, config });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Save Chatbot configurations
// @route   POST /api/v1/admin/chatbot-config
// @access  Private (Admin only)
export const saveChatbotConfig = async (req, res) => {
  try {
    const configPath = process.env.CHATBOT_CONFIG_PATH
      ? path.resolve(process.env.CHATBOT_CONFIG_PATH)
      : resolveMriTeamFile("chatbot_config.json");

    let currentConfig = {};
    if (fs.existsSync(configPath)) {
      try {
        currentConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
      } catch (e) {
        console.warn("Đọc config hiện tại lỗi, ghi đè mới:", e.message);
      }
    }

    const { 
      blacklist, 
      system_prompt,
      ocrTemperature1,
      ocrTemperature2,
      translatorTemperature,
      translatorMaxTokensK,
      ragSearchDepth,
      ragDocs,
    } = req.body;

    const defaultBlacklist = ["uống thuốc gì", "bao giờ chết", "tự tử", "đơn thuốc", "kê đơn", "sống được bao lâu"];
    const effectiveBlacklist = Array.isArray(blacklist) 
      ? blacklist 
      : (currentConfig.blacklist || defaultBlacklist);

    const effectivePrompt = (typeof system_prompt === "string" && system_prompt.trim().length > 0)
      ? system_prompt
      : (currentConfig.system_prompt || "Bạn là trợ lý AI y tế hỗ trợ sàng lọc (không đưa ra chẩn đoán), hỗ trợ bác sĩ phân tích hình ảnh thần kinh và trích xuất dữ liệu bệnh án lâm sàng.");

    const updatedConfig = {
      ...currentConfig,
      blacklist: effectiveBlacklist,
      system_prompt: effectivePrompt,
      ocrTemperature1: ocrTemperature1 !== undefined ? Number(ocrTemperature1) : (currentConfig.ocrTemperature1 ?? 0.65),
      ocrTemperature2: ocrTemperature2 !== undefined ? Number(ocrTemperature2) : (currentConfig.ocrTemperature2 ?? 0.40),
      translatorTemperature: translatorTemperature !== undefined ? Number(translatorTemperature) : (currentConfig.translatorTemperature ?? 0.70),
      translatorMaxTokensK: translatorMaxTokensK !== undefined ? Number(translatorMaxTokensK) : (currentConfig.translatorMaxTokensK ?? 4),
      ragSearchDepth: ragSearchDepth !== undefined ? Number(ragSearchDepth) : (currentConfig.ragSearchDepth ?? 10),
      ragDocs: Array.isArray(ragDocs) ? ragDocs : (currentConfig.ragDocs || []),
      updatedAt: new Date().toISOString(),
    };

    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(configPath, JSON.stringify(updatedConfig, null, 2), "utf8");

    res.status(200).json({ success: true, config: updatedConfig, message: "Lưu cấu hình hệ thống AI thành công!" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Lấy dashboard stats
// @route   GET /api/v1/admin/dashboard
// @access  Private (Admin)

// ─── 5. AI Model Versioning & Rollback (BUG-MLOPS-003 & BUG-MLOPS-005) ──────────
export const getAiModels = async (req, res) => {
  try {
    const { localResult, localRegistry } = readLocalMlopsArtifacts();
    let versions = [];
    let source = "default";

    // 1. Ưu tiên đọc từ Model Registry thực tế của hệ thống MLOps (models/model_registry.json)
    if (localRegistry && Array.isArray(localRegistry.versions) && localRegistry.versions.length > 0) {
      source = "model_registry";
      versions = localRegistry.versions.map((v) => ({
        version: v.version_id || path.basename(v.candidate_model_path || "resnet_active.keras"),
        accuracy: v.retrained_accuracy ?? 0,
        baselineAccuracy: v.baseline_accuracy ?? 0,
        accuracyDiff: v.accuracy_diff || "0%",
        macroF1: v.retrained_macro_f1 ?? null,
        baselineMacroF1: v.baseline_macro_f1 ?? null,
        gliomaRecall: v.retrained_glioma_recall ?? null,
        baselineGliomaRecall: v.baseline_glioma_recall ?? null,
        gatePassed: v.gate_passed ?? true,
        candidateModelPath: v.candidate_model_path || null,
        checkpointBackupPath: v.checkpoint_backup_path || null,
        comparison: v.comparison || null,
        status: v.status || (localRegistry.active_model === v.candidate_model_path ? "active" : "rollback_target"),
        deployedAt: v.deployed_at || v.created_at || new Date(),
      }));
    } else if (process.env.AI_MODEL_VERSIONS) {
      source = "env";
      try {
        versions = process.env.AI_MODEL_VERSIONS.split(",").map((entry) => {
          const parts = entry.trim().split(":");
          return {
            version: parts[0] || "",
            accuracy: parseFloat(parts[1]) || 0,
            status: parts[2] || "rollback_target",
            deployedAt: new Date(Date.now() - (versions.length * 30 * 24 * 60 * 60 * 1000)),
          };
        });
      } catch (parseErr) {
        console.warn("AI_MODEL_VERSIONS env parse error, using defaults.", parseErr.message);
        source = "default";
      }
    }

    // Fallback về danh sách mặc định nếu chưa có bản retrain nào trong registry hoặc env
    if (versions.length === 0) {
      source = "default";
      versions = [
        {
          version: "neuroscan-v2.1.0",
          accuracy: 96.8,
          status: "active",
          deployedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
        },
        {
          version: "neuroscan-v2.0.4",
          accuracy: 95.4,
          status: "rollback_target",
          deployedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
        {
          version: "neuroscan-v1.8.9",
          accuracy: 93.2,
          status: "rollback_target",
          deployedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
        },
      ];
    }

    res.status(200).json({
      success: true,
      versions,
      source,
      activeModel: localRegistry?.active_model || "models/resnet_risk_calibrated.keras",
      baselineModel: localRegistry?.baseline_model || "models/resnet_risk_calibrated.keras",
      latestComparison: localResult?.comparison || null,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const rollbackAiModel = async (req, res) => {
  try {
    const { version, target_model_path } = req.body;
    const requestedVersion = String(version || target_model_path || "").trim();
    if (
      !requestedVersion ||
      requestedVersion.includes("..") ||
      requestedVersion.startsWith("/") ||
      /[\\\0]/.test(requestedVersion) ||
      !/^[A-Za-z0-9._:/-]{1,180}$/.test(requestedVersion)
    ) {
      return res.status(400).json({ success: false, message: "Phiên bản AI cần khôi phục không hợp lệ." });
    }

    // Kiểm tra allowlist theo khóa thực tế trong model_registry.json nếu tệp tồn tại
    const regPath = resolveMriTeamFile("models/model_registry.json");
    let localRegistry = null;
    if (fs.existsSync(regPath)) {
      try {
        localRegistry = JSON.parse(fs.readFileSync(regPath, "utf8"));
        const allowed = new Set([
          localRegistry.baseline_model,
          localRegistry.active_model,
          localRegistry.previous_active_model,
          ...(Array.isArray(localRegistry.versions)
            ? localRegistry.versions.flatMap((v) => [
                v?.version_id,
                v?.candidate_model_path,
                v?.checkpoint_backup_path,
                v?.base_model_path,
                v?.version,
                v?.model_path,
                v?.id,
              ].filter(Boolean))
            : []),
        ].filter(Boolean).map(String));
        if (allowed.size > 0 && !allowed.has(requestedVersion)) {
          return res.status(400).json({ success: false, message: "Phiên bản AI không nằm trong danh sách được đăng ký (Model Registry)." });
        }
      } catch (_) {}
    }

    // Ánh xạ version_id sang đường dẫn .keras thật trong model_registry.json (tránh ghi nhầm version_id làm path)
    let resolvedModelPath = requestedVersion;
    if (localRegistry && Array.isArray(localRegistry.versions)) {
      const matched = localRegistry.versions.find(
        (v) =>
          v?.version_id === requestedVersion ||
          v?.version === requestedVersion ||
          v?.id === requestedVersion
      );
      if (matched) {
        resolvedModelPath =
          matched.candidate_model_path ||
          matched.checkpoint_backup_path ||
          matched.model_path ||
          matched.base_model_path ||
          requestedVersion;
      }
    }

    // Đồng bộ rollback với AI Server — trả lỗi thực tế nếu FastAPI từ chối hoặc ngoại tuyến (không trả 200 giả)
    let aiServerRollbackData = null;
    try {
      const AI_SERVER = getAiServerBase();
      const aiRes = await aiFetch(`${AI_SERVER}/retrain/rollback`, {
        method: "POST",
        headers: getInternalAiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ version: requestedVersion, target_model_path: resolvedModelPath }),
      });
      const aiBody = await aiRes.json().catch(() => ({}));
      if (!aiRes.ok) {
        const errStatus = aiRes.status >= 400 && aiRes.status < 600 ? aiRes.status : 502;
        return res.status(errStatus).json({
          success: false,
          message: aiBody?.detail || aiBody?.message || `AI Server từ chối rollback phiên bản ${requestedVersion} (HTTP ${aiRes.status}).`,
        });
      }
      aiServerRollbackData = aiBody;
    } catch (aiErr) {
      return res.status(503).json({
        success: false,
        message: `Không thể kết nối AI Server để khôi phục mô hình: ${aiErr.message}`,
      });
    }

    // Chỉ cập nhật Model Registry trên đĩa khi có đường dẫn .keras đã xác nhận từ AI Server hoặc registry
    const verifiedActiveModel = aiServerRollbackData?.active_model || (resolvedModelPath.endsWith(".keras") ? resolvedModelPath : null);
    if (verifiedActiveModel) {
      try {
        const regPath = resolveMriTeamFile("models/model_registry.json");
        if (fs.existsSync(regPath)) {
          const reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
          reg.previous_active_model = reg.active_model;
          reg.active_model = verifiedActiveModel;
          reg.last_rolled_back_at = new Date().toISOString();
          fs.writeFileSync(regPath, JSON.stringify(reg, null, 2), "utf8");
        }
      } catch (_) {}
    }

    const backupMeta = await backupAiModelSnapshotToStorage({
      eventType: "rollback_version",
      snapshot: {
        requestedVersion,
        resolvedModelPath,
        aiServerResponse: aiServerRollbackData,
      },
      user: req.user,
    });

    await recordAuditLog({
      action: "rollback-ai-model",
      entity: "AIModel",
      entityId: requestedVersion,
      performedBy: req.user.id,
      hospitalId: req.user.hospitalId || null,
      details: `Đã thực hiện rollback mô hình AI hệ thống về phiên bản: ${requestedVersion} (Backup: ${backupMeta.fileName})`,
    });

    res.status(200).json({
      success: true,
      message: `Khôi phục mô hình AI về phiên bản ${requestedVersion} thành công!`,
      currentVersion: requestedVersion,
      activeModel: verifiedActiveModel || resolvedModelPath,
      backup: backupMeta,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── 6. Support & Announcements ──────────────────────────────────────────────
