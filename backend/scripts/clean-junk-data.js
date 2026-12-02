const path = require("path");
const readline = require("readline");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const CONFIRM_FLAG = "--confirm-clean";
const CONFIRM_TOKEN = "DELETE_ALL_DATA";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const PROD_NAME_PATTERN = /(^|[._-])prod(uction)?([._-]|$)/i;

const STANDARD_SPECIALTIES = [
  "Nội tổng quát",
  "Tim mạch",
  "Nhi",
  "Tai Mũi Họng",
];

const STANDARD_ROOMS = [
  "Phòng 101 - Nội tổng quát",
  "Phòng 102 - Nội tổng quát",
  "Phòng 201 - Tim mạch",
  "Phòng 202 - Tim mạch",
  "Phòng 301 - Nhi",
  "Phòng 401 - Tai Mũi Họng",
  "Phòng Xét nghiệm Huyết học",
  "Phòng Xét nghiệm Sinh hóa",
  "Phòng Chẩn đoán hình ảnh",
];

const STANDARD_DOCTORS = [
  "Nguyễn Văn An",
  "Trần Thị Bình",
  "Lê Hoàng Cường",
  "Phạm Minh Dũng",
  "Võ Thị Hạnh",
  "Đặng Quốc Khánh",
];

const STANDARD_ACCOUNTS = [
  "admin",
  "letan_01",
  "letan_02",
  "bs_an",
  "bs_binh",
  "bs_cuong",
  "bs_dung",
  "bs_hanh",
  "bs_khanh",
  "ktv_huyethoc",
  "ktv_sinhhoa",
  "ktv_cdha",
  "benhnhan_01",
  "benhnhan_02",
];

function parseDatabaseTarget(databaseUrl) {
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
    return { error: "Thiếu DATABASE_URL nên không thể xác minh môi trường đích." };
  }
  try {
    const parsed = new URL(databaseUrl.trim());
    const host = (parsed.hostname || "").toLowerCase();
    const dbName = decodeURIComponent((parsed.pathname || "").replace(/^\/+/, ""));
    if (!host || !dbName) {
      return { error: "DATABASE_URL không hợp lệ (thiếu host hoặc tên database)." };
    }
    return { host, dbName, isLocal: LOCAL_HOSTS.has(host) };
  } catch {
    return { error: "DATABASE_URL không đúng định dạng URL." };
  }
}

function askInteractiveConfirmation(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function validateCleanSafety({
  env = process.env,
  argv = process.argv,
  isTTY = Boolean(process.stdin.isTTY),
  promptFn = askInteractiveConfirmation,
} = {}) {
  const nodeEnv = String(env.NODE_ENV || "").trim().toLowerCase();
  if (nodeEnv === "production") {
    return {
      ok: false,
      reason: "BLOCKED: Không được phép chạy db:clean khi NODE_ENV=production.",
    };
  }

  if (!argv.includes(CONFIRM_FLAG)) {
    return {
      ok: false,
      reason:
        `BLOCKED: Thiếu cờ xác nhận phá hủy dữ liệu (${CONFIRM_FLAG}). ` +
        `Lệnh này sẽ XÓA TOÀN BỘ dữ liệu giao dịch và dữ liệu ngoài danh sách demo.`,
    };
  }

  const target = parseDatabaseTarget(env.DATABASE_URL);
  if (target.error) {
    return { ok: false, reason: `BLOCKED: ${target.error}` };
  }

  if (PROD_NAME_PATTERN.test(target.host) || PROD_NAME_PATTERN.test(target.dbName)) {
    return {
      ok: false,
      reason:
        `BLOCKED: DATABASE_URL (${target.host}/${target.dbName}) có dấu hiệu là môi trường production.`,
    };
  }

  if (!target.isLocal) {
    const rawAllowlist = String(env.ALLOWED_REMOTE_TEST_HOSTS || "");
    const allowedHosts = rawAllowlist
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);

    if (allowedHosts.some((h) => h.includes("*"))) {
      return {
        ok: false,
        reason: "BLOCKED: ALLOWED_REMOTE_TEST_HOSTS không được phép chứa ký tự wildcard (*).",
      };
    }

    if (allowedHosts.some((h) => PROD_NAME_PATTERN.test(h))) {
      return {
        ok: false,
        reason: "BLOCKED: ALLOWED_REMOTE_TEST_HOSTS không được phép chứa hostname có dấu hiệu production.",
      };
    }

    const confirmHost = String(env.CONFIRM_TARGET_HOST || "").trim().toLowerCase();
    const confirmDb = String(env.CONFIRM_TARGET_DB || "").trim();

    if (
      env.ALLOW_REMOTE_TEST_DB !== "true" ||
      confirmDb !== target.dbName ||
      confirmHost !== target.host ||
      !allowedHosts.includes(target.host)
    ) {
      return {
        ok: false,
        reason:
          `BLOCKED: DATABASE_URL đang trỏ tới host từ xa (${target.host}/${target.dbName}). ` +
          `Để chạy trên DB test từ xa, bắt buộc đồng thời: ALLOW_REMOTE_TEST_DB=true, ` +
          `CONFIRM_TARGET_DB=${target.dbName}, CONFIRM_TARGET_HOST=${target.host}, ` +
          `và ${target.host} phải nằm trong ALLOWED_REMOTE_TEST_HOSTS.`,
      };
    }
  }

  const envToken = String(env.CONFIRM_DB_CLEAN || "").trim();
  if (envToken === CONFIRM_TOKEN) {
    return { ok: true, target };
  }

  if (isTTY) {
    const typed = await promptFn(
      `CẢNH BÁO: Sắp xóa toàn bộ dữ liệu giao dịch trên ${target.host}/${target.dbName}.\n` +
        `Nhập chính xác "${CONFIRM_TOKEN}" để tiếp tục: `
    );
    if (typed === CONFIRM_TOKEN) {
      return { ok: true, target };
    }
    return {
      ok: false,
      reason: "BLOCKED: Chuỗi xác nhận nhập vào không khớp. Đã hủy thao tác xóa.",
    };
  }

  return {
    ok: false,
    reason:
      `BLOCKED: Thiếu xác nhận thao tác phá hủy dữ liệu (CONFIRM_DB_CLEAN=${CONFIRM_TOKEN}).`,
  };
}

async function cleanJunkData({
  pool: injectedPool,
  env = process.env,
  argv = process.argv,
  isTTY = Boolean(process.stdin.isTTY),
  promptFn = askInteractiveConfirmation,
} = {}) {
  const safety = await validateCleanSafety({ env, argv, isTTY, promptFn });
  if (!safety.ok) {
    console.error(safety.reason);
    process.exitCode = 1;
    return false;
  }

  const pool = injectedPool || require("../src/config/db");
  console.log("=== BẮT ĐẦU DỌN DẸP DỮ LIỆU RÁC & LÀM SẠCH DATABASE ===");
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(2026112001)");

    console.log("1. Xóa toàn bộ dữ liệu giao dịch cũ (transactional data)...");
    await client.query('DELETE FROM "KetQuaXetNghiem"');
    await client.query('DELETE FROM "ThongBao"');
    await client.query('DELETE FROM "ChiDinhXetNghiem"');
    await client.query('DELETE FROM "KetQuaKham"');
    await client.query('DELETE FROM "HoSoBenhAn"');
    await client.query('DELETE FROM "HangDoi"');
    await client.query('DELETE FROM "DatLichKham"');
    console.log("   -> Đã xóa dữ liệu giao dịch khám bệnh / hàng đợi / xét nghiệm cũ.");

    console.log("2. Xóa toàn bộ lịch khám cũ / lịch ngoài bác sĩ chuẩn...");
    await client.query('DELETE FROM "LichKhamBacSi"');
    console.log("   -> Đã xóa các slot lịch khám cũ (sẽ được seed lại từ ngày hôm nay).");

    console.log("3. Gỡ liên kết phòng và tài khoản tạm thời để dọn dẹp...");
    await client.query(
      `UPDATE "TaiKhoan" SET phong_kham_id = NULL
       WHERE NOT (ten_dang_nhap = ANY($1::text[]))`,
      [STANDARD_ACCOUNTS]
    );
    await client.query(
      `UPDATE "BacSi" SET tai_khoan_id = NULL
       WHERE NOT (ho_ten = ANY($1::text[]))`,
      [STANDARD_DOCTORS]
    );

    console.log("4. Xóa các hồ sơ bệnh nhân rác...");
    const delBn = await client.query(
      `DELETE FROM "BenhNhan"
       WHERE tai_khoan_id IS NULL
          OR tai_khoan_id IN (
            SELECT id FROM "TaiKhoan" WHERE NOT (ten_dang_nhap = ANY($1::text[]))
          )`,
      [STANDARD_ACCOUNTS]
    );
    console.log(`   -> Đã xóa ${delBn.rowCount} hồ sơ bệnh nhân rác.`);

    console.log("5. Xóa các bác sĩ không thuộc danh sách chuẩn...");
    const delBs = await client.query(
      `DELETE FROM "BacSi" WHERE NOT (ho_ten = ANY($1::text[]))`,
      [STANDARD_DOCTORS]
    );
    console.log(`   -> Đã xóa ${delBs.rowCount} bác sĩ rác.`);

    console.log("6. Xóa các tài khoản không thuộc danh sách chuẩn...");
    const delTk = await client.query(
      `DELETE FROM "TaiKhoan" WHERE NOT (ten_dang_nhap = ANY($1::text[]))`,
      [STANDARD_ACCOUNTS]
    );
    console.log(`   -> Đã xóa ${delTk.rowCount} tài khoản rác/test.`);

    console.log("7. Xóa các phòng không thuộc danh sách chuẩn...");
    const delPk = await client.query(
      `DELETE FROM "PhongKham" WHERE NOT (ten_phong = ANY($1::text[]))`,
      [STANDARD_ROOMS]
    );
    console.log(`   -> Đã xóa ${delPk.rowCount} phòng rác.`);

    console.log("8. Xóa các chuyên khoa không thuộc danh sách chuẩn...");
    const delCk = await client.query(
      `DELETE FROM "ChuyenKhoa" WHERE NOT (ten_chuyen_khoa = ANY($1::text[]))`,
      [STANDARD_SPECIALTIES]
    );
    console.log(`   -> Đã xóa ${delCk.rowCount} chuyên khoa rác.`);

    console.log("9. Chuẩn hóa QuyTrinhKham & TinTuc...");
    await client.query('DELETE FROM "QuyTrinhKham"');
    await client.query(
      `DELETE FROM "TinTuc" WHERE tieu_de NOT IN (
        'Lịch làm việc và hướng dẫn đăng ký khám bệnh tại MEDICARE',
        'Khuyến cáo phòng ngừa bệnh đường hô hấp giao mùa',
        'Quy trình xét nghiệm cận lâm sàng nhanh chóng và tiện lợi'
      )`
    );

    await client.query("COMMIT");
    console.log("\n THỰC THI DỌN DẸP DỮ LIỆU RÁC THÀNH CÔNG!");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(" LỖI KHI DỌN DẸP DỮ LIỆU:", error.message);
    process.exitCode = 1;
    return false;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  cleanJunkData();
}

module.exports = {
  CONFIRM_FLAG,
  CONFIRM_TOKEN,
  cleanJunkData,
  parseDatabaseTarget,
  validateCleanSafety,
};
