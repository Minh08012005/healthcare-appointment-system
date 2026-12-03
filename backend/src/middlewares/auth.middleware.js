const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const { getJwtSecret } = require("../config/jwt");

const STATUS_ACTIVE = "HoatDong";

const authenticate = async (req, res, next) => {
  const secret = getJwtSecret();
  if (!secret) {
    console.error("LỖI CẤU HÌNH: thiếu JWT_SECRET trong backend/.env");
    return res
      .status(500)
      .json({ success: false, message: "Lỗi cấu hình server: thiếu JWT_SECRET" });
  }

  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ success: false, message: "Chưa đăng nhập" });
  }

  let payload;
  try {
    payload = jwt.verify(token, secret); // { id, role }
  } catch {
    return res
      .status(401)
      .json({ success: false, message: "Token không hợp lệ hoặc đã hết hạn" });
  }

  if (!payload || !Number.isInteger(payload.id) || payload.id <= 0) {
    return res
      .status(401)
      .json({ success: false, message: "Token không hợp lệ hoặc đã hết hạn" });
  }

  try {
    const result = await pool.query(
      `SELECT tk.id, tk.trang_thai, vt.ten_vai_tro AS role
       FROM "TaiKhoan" tk
       JOIN "VaiTro" vt ON vt.id = tk.vai_tro_id
       WHERE tk.id = $1`,
      [payload.id]
    );

    const account = result.rows[0];
    if (!account) {
      return res
        .status(401)
        .json({ success: false, message: "Tài khoản không hợp lệ" });
    }

    if (account.trang_thai !== STATUS_ACTIVE) {
      return res.status(401).json({
        success: false,
        message: "Tài khoản đã bị khóa hoặc không được phép truy cập",
        code: "ACCOUNT_LOCKED",
      });
    }

    // Luôn lấy id và role hiện tại từ Database, không tin hoàn toàn payload cũ trong JWT
    req.user = { id: account.id, role: account.role };
    return next();
  } catch (err) {
    console.error("Lỗi kiểm tra trạng thái tài khoản:", err.message);
    return res.status(500).json({ success: false, message: "Lỗi server" });
  }
};

module.exports = { authenticate };