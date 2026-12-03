const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// C5-03 + DEPLOY-02: lưu file kết quả xét nghiệm trên Supabase Storage Private Bucket
// (khi đã cấu hình SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) hoặc đĩa cục bộ (local dev).
// Cột KetQuaXetNghiem.file_ket_qua giữ nguyên format object key "lab-results/<tên file>".
// File chỉ được tải xuống qua API Backend có xác thực & phân quyền, không public bucket.

const UPLOAD_ROOT = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, "../../uploads"));
const RESULT_DIR_NAME = "lab-results";
const RESULT_DIR = path.join(UPLOAD_ROOT, RESULT_DIR_NAME);
const DEFAULT_SUPABASE_BUCKET = "lab-results";

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_MO_TA = 10000;

// Loại file được phép (nhận diện bằng chữ ký byte, KHÔNG tin tên file / Content-Type của client)
const FILE_TYPES = {
  pdf: { mime: "application/pdf", label: "PDF" },
  jpg: { mime: "image/jpeg", label: "JPEG" },
  png: { mime: "image/png", label: "PNG" },
  webp: { mime: "image/webp", label: "WebP" },
};

const STORED_PATTERN = /^lab-results\/kqxn-\d+-\d+-[0-9a-f]{12}\.(pdf|jpg|png|webp)$/;

const isProductionEnv = () =>
  String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";

const getSupabaseConfig = () => {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const bucket = (process.env.SUPABASE_STORAGE_BUCKET || "").trim() || DEFAULT_SUPABASE_BUCKET;

  if (!url && !serviceRoleKey) {
    if (isProductionEnv()) {
      throw new Error(
        "Môi trường production bắt buộc cấu hình SUPABASE_URL và SUPABASE_SERVICE_ROLE_KEY (không cho phép lưu file trên đĩa cục bộ)"
      );
    }
    return null;
  }
  if (!url || !serviceRoleKey) {
    throw new Error("Cấu hình Supabase chưa đầy đủ: cần cả SUPABASE_URL và SUPABASE_SERVICE_ROLE_KEY");
  }
  if (!bucket || /\s|\//.test(bucket)) {
    throw new Error("SUPABASE_STORAGE_BUCKET không hợp lệ");
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("SUPABASE_URL không hợp lệ");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("SUPABASE_URL phải sử dụng http hoặc https");
  }

  return { url, serviceRoleKey, bucket };
};

const getStorageMode = () => {
  const cfg = getSupabaseConfig();
  return cfg ? `supabase:${cfg.bucket}` : `local:${RESULT_DIR}`;
};

const encodeObjectPath = (objectKey) =>
  objectKey.split("/").map((part) => encodeURIComponent(part)).join("/");

const supabaseHeaders = (serviceRoleKey, extra = {}) => ({
  Authorization: `Bearer ${serviceRoleKey}`,
  apikey: serviceRoleKey,
  ...extra,
});

const detectFileType = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    return "webp";
  }
  return null;
};

const extOfStored = (stored) => {
  if (typeof stored !== "string" || !STORED_PATTERN.test(stored)) return null;
  const ext = stored.split(".").pop();
  return FILE_TYPES[ext] ? ext : null;
};

// Đường dẫn tuyệt đối từ giá trị lưu trong DB; null nếu giá trị lạ (chống path traversal)
const resolveStoredPath = (stored) => {
  if (typeof stored !== "string" || !STORED_PATTERN.test(stored)) return null;
  const abs = path.resolve(UPLOAD_ROOT, stored);
  return abs.startsWith(RESULT_DIR + path.sep) ? abs : null;
};

// Tên file do server sinh (không dùng tên client): lab-results/kqxn-<chiDinhId>-<thời gian>-<ngẫu nhiên>.<ext>
const saveResultFile = async (chiDinhId, buffer, ext) => {
  const fileType = FILE_TYPES[ext];
  if (!fileType) throw new Error(`Định dạng file không được hỗ trợ: ${ext}`);

  const name = `kqxn-${chiDinhId}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
  const objectKey = `${RESULT_DIR_NAME}/${name}`;
  const cfg = getSupabaseConfig();

  if (cfg) {
    const endpoint = `${cfg.url}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${encodeObjectPath(objectKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: supabaseHeaders(cfg.serviceRoleKey, {
        "Content-Type": fileType.mime,
        "x-upsert": "false",
      }),
      body: buffer,
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Không upload được file lên Supabase Storage (${res.status}): ${detail}`);
    }
    return objectKey;
  }

  await fs.promises.mkdir(RESULT_DIR, { recursive: true });
  await fs.promises.writeFile(path.join(RESULT_DIR, name), buffer, { flag: "wx" });
  return objectKey;
};

// Đọc nội dung file từ Private Bucket hoặc local disk; null nếu object key lạ hoặc không tồn tại
const readStoredFile = async (stored) => {
  const ext = extOfStored(stored);
  if (!ext) return null;

  const cfg = getSupabaseConfig();
  if (cfg) {
    const endpoint = `${cfg.url}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${encodeObjectPath(stored)}`;
    const res = await fetch(endpoint, {
      method: "GET",
      headers: supabaseHeaders(cfg.serviceRoleKey),
      signal: AbortSignal.timeout(15000),
    });

    if (res.status === 404) return null;
    if (res.status === 400) {
      const errBody = await res.json().catch(() => null);
      if (String(errBody?.statusCode) === "404" || errBody?.error === "not_found") {
        return null;
      }
      throw new Error(`Không tải được file từ Supabase Storage (${res.status}): ${errBody?.message || "Bad Request"}`);
    }
    if (!res.ok) {
      throw new Error(`Không tải được file từ Supabase Storage (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const abs = resolveStoredPath(stored);
  if (!abs) return null;
  try {
    return await fs.promises.readFile(abs);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
};

const removeStoredFile = async (stored) => {
  if (typeof stored !== "string" || !STORED_PATTERN.test(stored)) return;

  const cfg = getSupabaseConfig();
  if (cfg) {
    const endpoint = `${cfg.url}/storage/v1/object/${encodeURIComponent(cfg.bucket)}`;
    try {
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: supabaseHeaders(cfg.serviceRoleKey, {
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({ prefixes: [stored] }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        console.warn(`[Storage] Không xóa được object Supabase (${res.status}): ${detail}`);
      }
    } catch (err) {
      console.warn(`[Storage] Lỗi kết nối khi xóa object Supabase: ${err.message}`);
    }
    return;
  }

  const abs = resolveStoredPath(stored);
  if (abs) await fs.promises.unlink(abs).catch(() => {});
};

// Gửi file kết quả qua Backend với đầy đủ security headers (không dùng public/signed URL)
const sendResultFile = async (res, stored, chiDinhId) => {
  const ext = extOfStored(stored);
  if (!ext) {
    return res.status(404).json({ success: false, message: "Không tìm thấy file kết quả", code: "FILE_NOT_FOUND" });
  }
  const buf = await readStoredFile(stored);
  if (!buf) {
    return res.status(404).json({ success: false, message: "Không tìm thấy file kết quả", code: "FILE_NOT_FOUND" });
  }

  res.set({
    "Content-Type": FILE_TYPES[ext].mime,
    "Content-Disposition": `inline; filename="ket-qua-xet-nghiem-${chiDinhId}.${ext}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  return res.status(200).send(buf);
};

module.exports = {
  UPLOAD_ROOT,
  RESULT_DIR,
  MAX_FILE_SIZE,
  MAX_MO_TA,
  FILE_TYPES,
  getSupabaseConfig,
  getStorageMode,
  detectFileType,
  saveResultFile,
  readStoredFile,
  resolveStoredPath,
  extOfStored,
  removeStoredFile,
  sendResultFile,
};
