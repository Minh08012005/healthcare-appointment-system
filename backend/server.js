const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const app = require("./src/app");
const { batDauJobCheckin } = require("./src/jobs/checkinBackground.job");
const { getSupabaseConfig, getStorageMode } = require("./src/utils/labResultFile");

const PORT = process.env.PORT || 3000;

const validateStartupConfig = () => {
  const isProd = String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";
  const errors = [];

  const dbUrl = (process.env.DATABASE_URL || "").trim();
  const jwtSecret = (process.env.JWT_SECRET || "").trim();

  if (isProd) {
    if (!dbUrl) {
      errors.push("Thiếu DATABASE_URL cho môi trường production");
    } else {
      try {
        new URL(dbUrl);
      } catch {
        errors.push("DATABASE_URL không đúng định dạng URL");
      }
    }

    if (!jwtSecret) {
      errors.push("Thiếu JWT_SECRET cho môi trường production");
    }

    const rawCors = String(process.env.CORS_ORIGINS || "").trim();
    if (!rawCors) {
      errors.push("Thiếu CORS_ORIGINS cho môi trường production");
    } else if (rawCors.split(",").some((o) => o.trim() === "*")) {
      errors.push("CORS_ORIGINS không được phép chứa wildcard '*'");
    } else if (app.parseCorsOrigins(rawCors, { isProduction: true }).length === 0) {
      errors.push("CORS_ORIGINS không có origin http/https hợp lệ");
    }
  }

  try {
    getSupabaseConfig();
  } catch (err) {
    errors.push(err.message);
  }

  if (errors.length > 0) {
    throw new Error(`Lỗi cấu hình khởi động Server:\n- ${errors.join("\n- ")}`);
  }
};

const startServer = () => {
  try {
    validateStartupConfig();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
    return null;
  }

  const isProd = String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";
  return app.listen(PORT, () => {
    console.log(`Server running on port ${PORT} (NODE_ENV=${process.env.NODE_ENV || "development"})`);
    if (!isProd) {
      console.log(`API health check: http://localhost:${PORT}/api/health`);
      if (!(process.env.JWT_SECRET || "").trim()) {
        console.error("CẢNH BÁO: Thiếu JWT_SECRET trong backend/.env, Login sẽ không hoạt động");
      }
    } else {
      console.log(`API health check path: /api/health`);
      console.log(`[CORS] Allowed origins: ${app.parseCorsOrigins(process.env.CORS_ORIGINS, { isProduction: true }).join(", ")}`);
    }
    console.log(`[Storage] Lab result driver: ${getStorageMode()}`);

    // Giữ tùy chọn bật job rõ ràng để local/dev không tự sửa DB dùng chung.
    if (process.env.ENABLE_C3_BACKGROUND === "true") {
      console.log(`[C3-03/C3-09] Background jobs: BẬT${process.env.C3_JOB_DRY_RUN === "true" ? " (DRY-RUN, không ghi DB)" : ""}`);
      batDauJobCheckin();
    } else {
      console.warn("[C3-03/C3-09] Background jobs: TẮT; auto-recall C3-09 sẽ không chạy. Đặt ENABLE_C3_BACKGROUND=true để bật.");
    }
  });
};

if (require.main === module) {
  startServer();
}

module.exports = { validateStartupConfig, startServer };
