import { Storage } from "@google-cloud/storage";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_UPLOADS_DIR = path.resolve(__dirname, "../../uploads");

let storage = null;
let bucket = null;

const initGCS = () => {
  if (bucket) return bucket;

  const bucketName = process.env.GCS_BUCKET_NAME;
  if (!bucketName) return null;

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  storage = keyFile
    ? new Storage({ keyFilename: path.resolve(keyFile) })
    : new Storage();

  bucket = storage.bucket(bucketName);
  return bucket;
};

// ── Local file fallback ────────────────────────────────────────────────────────

const sanitizeFolderSegment = (folder = "patient-records") =>
  String(folder || "patient-records")
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .map((seg) => seg.replace(/[^a-zA-Z0-9._-]/g, "_"))
    .join("/") || "patient-records";

const saveLocally = (fileBuffer, originalName, folder) => {
  const safeFolder = sanitizeFolderSegment(folder);
  const dir = path.resolve(LOCAL_UPLOADS_DIR, safeFolder);
  if (!dir.startsWith(LOCAL_UPLOADS_DIR + path.sep) && dir !== LOCAL_UPLOADS_DIR) {
    throw new Error("Đường dẫn thư mục lưu trữ không hợp lệ.");
  }
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const timestamp = Date.now();
  const safeName = path.basename(String(originalName || "file")).replace(/[^a-zA-Z0-9._-]/g, "_");
  const filename = `${timestamp}_${safeName}`;
  const fullPath = path.resolve(dir, filename);
  if (!fullPath.startsWith(LOCAL_UPLOADS_DIR + path.sep)) {
    throw new Error("Đường dẫn tệp lưu trữ không hợp lệ.");
  }
  fs.writeFileSync(fullPath, fileBuffer);
  return `/uploads/${safeFolder}/${filename}`;
};

const deleteLocally = (fileUrl) => {
  try {
    const cleanUrl = String(fileUrl || "").split("?")[0];
    const rel = decodeURIComponent(cleanUrl.replace(/^\/uploads\//, ""));
    const filePath = path.resolve(LOCAL_UPLOADS_DIR, rel);
    if (!filePath.startsWith(LOCAL_UPLOADS_DIR + path.sep)) {
      return;
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Bỏ qua lỗi xóa file local
  }
};

// ── Exports ───────────────────────────────────────────────────────────────────

export const uploadToGCS = async (fileBuffer, originalName, mimeType, folder = "patient-records") => {
  const b = initGCS();

  if (!b) {
    // GCS chưa cấu hình → lưu local
    return saveLocally(fileBuffer, originalName, folder);
  }

  const safeFolder = sanitizeFolderSegment(folder);
  const timestamp = Date.now();
  const safeName = path.basename(String(originalName || "file")).replace(/[^a-zA-Z0-9._-]/g, "_");
  const destPath = `${safeFolder}/${timestamp}_${safeName}`;

  const file = b.file(destPath);
  await file.save(fileBuffer, {
    metadata: { contentType: mimeType },
    resumable: false,
  });

  // Bảo mật y tế: KHÔNG gọi file.makePublic() — trả Signed URL V4 có hạn 15 phút
  const [signedUrl] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + 15 * 60 * 1000,
  });
  return signedUrl;
};

export const deleteFromGCS = async (fileUrl) => {
  if (!fileUrl) return;

  if (fileUrl.startsWith("/uploads/")) {
    deleteLocally(fileUrl);
    return;
  }

  const b = initGCS();
  if (!b) return;

  try {
    const bucketName = process.env.GCS_BUCKET_NAME;
    const prefix = `https://storage.googleapis.com/${bucketName}/`;
    if (!fileUrl.startsWith(prefix)) return;

    const filePath = fileUrl.slice(prefix.length);
    await b.file(filePath).delete();
  } catch {
    // Không throw lỗi nếu xóa GCS thất bại
  }
};
