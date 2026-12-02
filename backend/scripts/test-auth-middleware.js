const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");

// Thiết lập env kiểm thử cô lập trước khi nạp app/config (không kết nối Neon)
const TEST_SECRET = "test-jwt-secret-for-fix-02-isolated-only";
process.env.JWT_SECRET = TEST_SECRET;
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/medicare_mock";
process.env.ENABLE_C3_BACKGROUND = "false";

const pool = require("../src/config/db");

// Stateful in-memory DB stub cho toàn bộ pool.query (tuyệt đối không mở socket tới Neon)
const accounts = new Map([
  [1, { id: 1, ten_dang_nhap: "admin_test", email: "a@test.vn", so_dien_thoai: "0900000001", vai_tro_id: 5, role: "Quản trị viên", trang_thai: "HoatDong", phong_kham_id: null }],
  [2, { id: 2, ten_dang_nhap: "letan_test", email: "lt@test.vn", so_dien_thoai: "0900000002", vai_tro_id: 3, role: "Lễ tân", trang_thai: "HoatDong", phong_kham_id: 1 }],
  [3, { id: 3, ten_dang_nhap: "bs_test", email: "bs@test.vn", so_dien_thoai: "0900000003", vai_tro_id: 2, role: "Bác sĩ", trang_thai: "HoatDong", phong_kham_id: null }],
  [4, { id: 4, ten_dang_nhap: "xn_test", email: "xn@test.vn", so_dien_thoai: "0900000004", vai_tro_id: 4, role: "Xét nghiệm", trang_thai: "HoatDong", phong_kham_id: 8 }],
  [5, { id: 5, ten_dang_nhap: "bn_test", email: "bn@test.vn", so_dien_thoai: "0900000005", vai_tro_id: 1, role: "Bệnh nhân", trang_thai: "HoatDong", phong_kham_id: null }],
  [6, { id: 6, ten_dang_nhap: "locked_test", email: "lk@test.vn", so_dien_thoai: "0900000006", vai_tro_id: 1, role: "Bệnh nhân", trang_thai: "BiKhoa", phong_kham_id: null }],
]);

let simulateAuthDbError = false;
let authCheckQueryCount = 0;

pool.query = async (sql, params = []) => {
  const s = String(sql).replace(/\s+/g, " ").trim();

  // 1. Truy vấn kiểm tra trạng thái tài khoản từ auth.middleware.js
  if (s.includes('FROM "TaiKhoan" tk') && s.includes('JOIN "VaiTro" vt') && s.includes("WHERE tk.id = $1")) {
    authCheckQueryCount += 1;
    if (simulateAuthDbError) {
      throw new Error("FATAL: password authentication failed for mock neon host ep-secret.neon.tech");
    }
    const acc = accounts.get(params[0]);
    if (!acc) return { rowCount: 0, rows: [] };
    return {
      rowCount: 1,
      rows: [{ id: acc.id, trang_thai: acc.trang_thai, role: acc.role }],
    };
  }

  // 2. Truy vấn GET /api/auth/me
  if (s.includes('FROM "TaiKhoan" tk') && s.includes('LEFT JOIN "BenhNhan" bn') && s.includes("WHERE tk.id = $1")) {
    const acc = accounts.get(params[0]);
    if (!acc) return { rowCount: 0, rows: [] };
    return {
      rowCount: 1,
      rows: [{
        id: acc.id,
        username: acc.ten_dang_nhap,
        email: acc.email,
        so_dien_thoai: acc.so_dien_thoai,
        trang_thai: acc.trang_thai,
        role: acc.role,
        benh_nhan_id: acc.role === "Bệnh nhân" ? 500 + acc.id : null,
        ho_ten: acc.role === "Bệnh nhân" ? "Bệnh nhân Test" : null,
      }],
    };
  }

  // 3. Admin khóa/mở khóa tài khoản: PATCH /api/admin/accounts/:id/status
  if (s.startsWith('UPDATE "TaiKhoan" tk SET trang_thai = $2')) {
    const [targetId, newStatus, staffRoles] = params;
    const acc = accounts.get(targetId);
    if (!acc || !staffRoles.includes(acc.role)) return { rowCount: 0, rows: [] };
    acc.trang_thai = newStatus;
    return { rowCount: 1, rows: [{ id: acc.id }] };
  }
  if (s.includes('FROM "TaiKhoan" tk') && s.includes("vt.ten_vai_tro = ANY($2::text[])")) {
    const [targetId, staffRoles] = params;
    const acc = accounts.get(targetId);
    if (!acc || !staffRoles.includes(acc.role)) return { rowCount: 0, rows: [] };
    return {
      rowCount: 1,
      rows: [{
        id: acc.id,
        ten_dang_nhap: acc.ten_dang_nhap,
        trang_thai: acc.trang_thai,
        phong_kham_id: acc.phong_kham_id,
        vai_tro_id: acc.vai_tro_id,
        ten_vai_tro: acc.role,
        bac_si_id: null,
        bac_si_ho_ten: null,
      }],
    };
  }

  // 4. Admin list accounts
  if (s.includes('FROM "TaiKhoan" tk') && s.includes("vt.ten_vai_tro = ANY($1::text[])")) {
    const items = [...accounts.values()]
      .filter((a) => params[0].includes(a.role))
      .map((a) => ({
        id: a.id,
        ten_dang_nhap: a.ten_dang_nhap,
        trang_thai: a.trang_thai,
        phong_kham_id: a.phong_kham_id,
        vai_tro_id: a.vai_tro_id,
        ten_vai_tro: a.role,
        bac_si_id: null,
        bac_si_ho_ten: null,
      }));
    return { rowCount: items.length, rows: items };
  }

  // 5. Các API nghiệp vụ đại diện cho từng vai trò
  if (s.includes('SELECT id FROM "BenhNhan" WHERE tai_khoan_id = $1')) {
    const acc = accounts.get(params[0]);
    if (!acc || acc.role !== "Bệnh nhân") return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [{ id: 500 + acc.id }] };
  }
  if (s.includes('FROM "DatLichKham" d')) {
    return { rowCount: 0, rows: [] };
  }
  if (s.includes('FROM "BacSi" WHERE tai_khoan_id = $1')) {
    const acc = accounts.get(params[0]);
    if (!acc || acc.role !== "Bác sĩ") return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [{ id: 300 + acc.id, ho_ten: "BS Test", cap_bac: "BS", chuyen_khoa_id: 1 }] };
  }
  if (s.includes('FROM "LichKhamBacSi" l')) {
    return { rowCount: 0, rows: [] };
  }
  if (s.includes('SELECT phong_kham_id FROM "TaiKhoan" WHERE id = $1')) {
    const acc = accounts.get(params[0]);
    return acc ? { rowCount: 1, rows: [{ phong_kham_id: acc.phong_kham_id }] } : { rowCount: 0, rows: [] };
  }
  if (s.includes('FROM "PhongKham"') && s.includes("WHERE") && s.includes("id = $1")) {
    return { rowCount: 1, rows: [{ id: params[0], ten_phong: "Phòng Mock", loai_phong: "Phòng khám", chuyen_khoa_id: 1, ten_chuyen_khoa: "Nội tổng quát" }] };
  }
  if (s.includes("AS d")) {
    return { rowCount: 1, rows: [{ d: "2026-12-02" }] };
  }
  if (s.includes('FROM "ChiDinhXetNghiem" c')) {
    return { rowCount: 0, rows: [] };
  }
  if (s.includes('FROM "HangDoi" h')) {
    return { rowCount: 0, rows: [] };
  }
  if (s.includes('FROM "TinTuc"')) {
    return { rowCount: 0, rows: [] };
  }

  return { rowCount: 0, rows: [] };
};

pool.connect = async () => {
  throw new Error("Mock test không được phép mở kết nối DB thật");
};

const app = require("../src/app");
const { authenticate } = require("../src/middlewares/auth.middleware");

const sign = (payload, opts = { expiresIn: "1d" }) => jwt.sign(payload, TEST_SECRET, opts);

let server;
let baseUrl;
let passed = 0;
let failed = 0;

async function callApi(method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`);
    failed += 1;
  }
}

(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    console.log("=== KIỂM THỬ FIX 02 – AUTHENTICATION & AUTHORIZATION ===\n");

    const adminTok = sign({ id: 1, role: "Quản trị viên" });
    const ltTok = sign({ id: 2, role: "Lễ tân" });
    const bsTok = sign({ id: 3, role: "Bác sĩ" });
    const xnTok = sign({ id: 4, role: "Xét nghiệm" });
    const bnTok = sign({ id: 5, role: "Bệnh nhân" });
    const lockedTok = sign({ id: 6, role: "Bệnh nhân" });
    const deletedTok = sign({ id: 9999, role: "Bệnh nhân" });

    // 1. JWT hợp lệ + tài khoản HoatDong -> PASS
    await test("1. JWT hợp lệ + tài khoản HoatDong -> PASS (200)", async () => {
      const r = await callApi("GET", "/api/auth/me", bnTok);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.data?.data?.user?.id, 5);
    });

    // 2. JWT hợp lệ + tài khoản BiKhoa -> bị từ chối
    await test("2. JWT hợp lệ + tài khoản BiKhoa -> bị từ chối (401 ACCOUNT_LOCKED)", async () => {
      const rMe = await callApi("GET", "/api/auth/me", lockedTok);
      const rBiz = await callApi("GET", "/api/appointments", lockedTok);
      assert.strictEqual(rMe.status, 401);
      assert.strictEqual(rBiz.status, 401);
      assert.strictEqual(rBiz.data?.code, "ACCOUNT_LOCKED");
    });

    // 3. JWT cũ của tài khoản vừa bị khóa bởi Admin -> bị từ chối ngay; mở khóa lại -> hoạt động lại
    await test("3. JWT cũ của tài khoản vừa bị Admin khóa -> bị từ chối ngay; mở khóa lại -> hoạt động lại", async () => {
      const before = await callApi("GET", "/api/lab/orders", xnTok);
      assert.strictEqual(before.status, 200);

      // Admin khóa tài khoản Xét nghiệm (#4) qua API hiện tại
      const lockRes = await callApi("PATCH", "/api/admin/accounts/4/status", adminTok, { trang_thai: "BiKhoa" });
      assert.strictEqual(lockRes.status, 200);
      assert.strictEqual(lockRes.data?.data?.trang_thai, "BiKhoa");

      // Token cũ lập tức bị từ chối ở cả /auth/me và API nghiệp vụ
      const afterMe = await callApi("GET", "/api/auth/me", xnTok);
      const afterBiz = await callApi("GET", "/api/lab/orders", xnTok);
      assert.strictEqual(afterMe.status, 401);
      assert.strictEqual(afterBiz.status, 401);
      assert.strictEqual(afterBiz.data?.code, "ACCOUNT_LOCKED");

      // Admin mở khóa lại -> token cũ chưa hết hạn hoạt động lại
      const unlockRes = await callApi("PATCH", "/api/admin/accounts/4/status", adminTok, { trang_thai: "HoatDong" });
      assert.strictEqual(unlockRes.status, 200);
      const restored = await callApi("GET", "/api/lab/orders", xnTok);
      assert.strictEqual(restored.status, 200);
    });

    // 4. JWT của tài khoản không tồn tại (đã xóa) -> bị từ chối
    await test("4. JWT của tài khoản không tồn tại -> bị từ chối (401)", async () => {
      const r = await callApi("GET", "/api/appointments", deletedTok);
      assert.strictEqual(r.status, 401);
    });

    // 5. JWT hết hạn -> bị từ chối (không gọi DB)
    await test("5. JWT hết hạn -> bị từ chối (401) và không truy vấn DB", async () => {
      const expiredTok = sign({ id: 5, role: "Bệnh nhân" }, { expiresIn: -10 });
      const beforeQueries = authCheckQueryCount;
      const r = await callApi("GET", "/api/appointments", expiredTok);
      assert.strictEqual(r.status, 401);
      assert.strictEqual(authCheckQueryCount, beforeQueries);
    });

    // 6. JWT không hợp lệ / sai chữ ký / thiếu id -> bị từ chối (không gọi DB)
    await test("6. JWT sai chữ ký, malformed hoặc thiếu id -> bị từ chối (401) và không truy vấn DB", async () => {
      const badSig = jwt.sign({ id: 5, role: "Bệnh nhân" }, "wrong-secret");
      const missingId = sign({ role: "Quản trị viên" });
      const beforeQueries = authCheckQueryCount;

      for (const tok of ["not-a-jwt", badSig, missingId, ""]) {
        const r = await callApi("GET", "/api/admin/accounts", tok);
        assert.strictEqual(r.status, 401);
      }
      assert.strictEqual(authCheckQueryCount, beforeQueries);
    });

    // 7. Database lỗi khi kiểm tra trạng thái -> không cho phép truy cập & không lộ thông tin nhạy cảm
    await test("7. Database lỗi khi kiểm tra trạng thái -> từ chối (500), không gọi next, không lộ chi tiết DB", async () => {
      simulateAuthDbError = true;
      let nextCalled = false;
      const fakeReq = { headers: { authorization: `Bearer ${bnTok}` } };
      let resStatus = null;
      let resBody = null;
      const fakeRes = {
        status(code) { resStatus = code; return this; },
        json(body) { resBody = body; return this; },
      };

      try {
        await authenticate(fakeReq, fakeRes, () => { nextCalled = true; });
      } finally {
        simulateAuthDbError = false;
      }

      assert.strictEqual(nextCalled, false);
      assert.strictEqual(resStatus, 500);
      assert.deepStrictEqual(resBody, { success: false, message: "Lỗi server" });
      assert(!JSON.stringify(resBody).includes("neon.tech"));
    });

    // 8. Các vai trò Admin, Receptionist, Doctor, Technician, Patient hoạt động đúng & cập nhật role từ DB
    await test("8. Đủ 5 vai trò hoạt động đúng trên các route bảo vệ và dùng role mới nhất từ DB", async () => {
      assert.strictEqual((await callApi("GET", "/api/admin/accounts", adminTok)).status, 200);
      assert.strictEqual((await callApi("GET", "/api/reception/queue?phong_kham_id=1", ltTok)).status, 200);
      assert.strictEqual((await callApi("GET", "/api/doctor/schedules", bsTok)).status, 200);
      assert.strictEqual((await callApi("GET", "/api/lab/orders", xnTok)).status, 200);
      assert.strictEqual((await callApi("GET", "/api/appointments", bnTok)).status, 200);

      // Phân quyền trái vai trò vẫn trả 403
      assert.strictEqual((await callApi("GET", "/api/admin/accounts", bnTok)).status, 403);
      assert.strictEqual((await callApi("GET", "/api/reception/queue?phong_kham_id=1", bsTok)).status, 403);

      // Giả lập JWT cũ mang role "Quản trị viên" nhưng DB đã đổi role tài khoản #2 về "Lễ tân" -> vẫn bị 403 trên route Admin
      const staleAdminTokForLt = sign({ id: 2, role: "Quản trị viên" });
      assert.strictEqual((await callApi("GET", "/api/admin/accounts", staleAdminTokForLt)).status, 403);
    });

    // 9. Các API public/auth/cấu trúc req.user không bị breaking change
    await test("9. API public, /auth/logout và cấu trúc req.user { id, role } không bị breaking change", async () => {
      assert.strictEqual((await callApi("GET", "/api/health")).status, 200);
      assert.strictEqual((await callApi("GET", "/api/public/news")).status, 200);

      const logoutOk = await callApi("POST", "/api/auth/logout", bnTok);
      assert.strictEqual(logoutOk.status, 200);
      assert.strictEqual(logoutOk.data?.success, true);

      let capturedUser = null;
      const reqObj = { headers: { authorization: `Bearer ${adminTok}` } };
      await authenticate(
        reqObj,
        { status() { return this; }, json() { return this; } },
        () => { capturedUser = reqObj.user; }
      );
      assert.deepStrictEqual(capturedUser, { id: 1, role: "Quản trị viên" });
    });

    console.log(`\n=== TỔNG KẾT TEST FIX 02: ${passed} PASS, ${failed} FAIL ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})();
