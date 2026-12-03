const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");

// Cô lập hoàn toàn khỏi Neon Production
const TEST_SECRET = "test-jwt-secret-for-fix-03-isolated-only";
process.env.JWT_SECRET = TEST_SECRET;
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/medicare_mock";
process.env.ENABLE_C3_BACKGROUND = "false";

const pool = require("../src/config/db");

// Mô phỏng PostgreSQL transactional + row-level FOR UPDATE + Partial Unique Index
const accounts = new Map([
  [1, { id: 1, trang_thai: "HoatDong", role: "Bệnh nhân" }],
  [2, { id: 2, trang_thai: "HoatDong", role: "Bệnh nhân" }],
  [3, { id: 3, trang_thai: "HoatDong", role: "Bác sĩ" }],
]);

const resetState = () => ({
  BenhNhan: [
    { id: 101, tai_khoan_id: 1 },
    { id: 102, tai_khoan_id: 2 },
  ],
  BacSi: [
    { id: 201, tai_khoan_id: 3, ho_ten: "BS Nguyễn Văn A", cap_bac: "CKI", muc_phi: 300000, chuyen_khoa_id: 1 },
    { id: 202, tai_khoan_id: 99, ho_ten: "BS Trần Thị B", cap_bac: "ThS", muc_phi: 350000, chuyen_khoa_id: 1 },
  ],
  ChuyenKhoa: [{ id: 1, ten_chuyen_khoa: "Nội tổng quát" }],
  PhongKham: [
    { id: 301, ten_phong: "Phòng 101" },
    { id: 302, ten_phong: "Phòng 102" },
  ],
  LichKhamBacSi: [
    // Slot 1: BS 201 lúc 08:00 ngày 2026-12-10, online=2
    { id: 1, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-10", gio_bat_dau: "08:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: 3600 },
    // Slot 2: BS 202 cùng giờ 08:00 ngày 2026-12-10 (khác bác sĩ, cùng khung giờ!)
    { id: 2, bac_si_id: 202, phong_kham_id: 302, ngay: "2026-12-10", gio_bat_dau: "08:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: 3600 },
    // Slot 3: BS 201 khung giờ khác 09:00 ngày 2026-12-10
    { id: 3, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-10", gio_bat_dau: "09:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: 7200 },
    // Slot 4: Chỉ còn 1 slot online (test concurrency + overbooking)
    { id: 4, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-11", gio_bat_dau: "08:00:00", so_slot_online: 1, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: 86400 },
    // Slot 5: Không hoạt động
    { id: 5, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-12", gio_bat_dau: "08:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "DaHuy", giay_con_lai: 86400 },
    // Slot 6: Còn < 10 phút
    { id: 6, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-12", gio_bat_dau: "09:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: 300 },
    // Slot 7: Đã qua
    { id: 7, bac_si_id: 201, phong_kham_id: 301, ngay: "2026-12-12", gio_bat_dau: "10:00:00", so_slot_online: 2, so_slot_da_dat: 0, trang_thai: "HoatDong", giay_con_lai: -60 },
  ],
  DatLichKham: [],
  HangDoi: [],
  HoSoBenhAn: [],
  ChiDinhXetNghiem: [],
  nextApptId: 1000,
});

let committedDb = resetState();
let injectUpdateError = false;
let injectDatLichSyncError = false;
let datLichUpdateCalls = 0;
let bypassAppDupCheckOnce = false; // dùng để test lớp bảo vệ 23505 ở DB

// Hàng đợi khóa theo row key (mô phỏng FOR UPDATE blocking giữa các transaction)
const rowLocks = new Map();
async function acquireLock(key, heldSet) {
  if (heldSet.has(key)) return;
  while (rowLocks.has(key)) {
    await rowLocks.get(key);
  }
  let releaseFn;
  const p = new Promise((res) => { releaseFn = res; });
  rowLocks.set(key, p);
  heldSet.set(key, () => {
    rowLocks.delete(key);
    releaseFn();
  });
}
function releaseAllLocks(heldSet) {
  for (const fn of heldSet.values()) fn();
  heldSet.clear();
}

// auth.middleware.js dùng pool.query
pool.query = async (sql, params = []) => {
  const s = String(sql).replace(/\s+/g, " ").trim();
  if (s.includes('FROM "TaiKhoan" tk') && s.includes('JOIN "VaiTro" vt')) {
    const acc = accounts.get(params[0]);
    if (!acc) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [{ id: acc.id, trang_thai: acc.trang_thai, role: acc.role }] };
  }
  return { rowCount: 0, rows: [] };
};

pool.connect = async () => {
  let txSnapshot = null;
  const heldLocks = new Map();

  const db = () => txSnapshot || committedDb;

  return {
    on() {},
    removeListener() {},
    release() {
      releaseAllLocks(heldLocks);
    },
    async query(sql, params = []) {
      const s = String(sql).replace(/\s+/g, " ").trim();

      if (s === "BEGIN") {
        txSnapshot = JSON.parse(JSON.stringify(committedDb));
        return { rowCount: 0, rows: [] };
      }
      if (s === "COMMIT") {
        // Kiểm tra lại Partial Unique Index trước khi commit trên committedDb
        committedDb = txSnapshot;
        txSnapshot = null;
        releaseAllLocks(heldLocks);
        return { rowCount: 0, rows: [] };
      }
      if (s === "ROLLBACK") {
        txSnapshot = null;
        releaseAllLocks(heldLocks);
        return { rowCount: 0, rows: [] };
      }

      // Step 2: BenhNhan lookup (+ FOR UPDATE)
      if (s.includes('FROM "BenhNhan"') && s.includes("tai_khoan_id = $1")) {
        const taiKhoanId = params[0];
        if (s.includes("FOR UPDATE")) {
          await acquireLock(`BenhNhan:tk:${taiKhoanId}`, heldLocks);
          // Đọc lại snapshot mới nhất sau khi lấy được lock (giống Read Committed của PostgreSQL!)
          txSnapshot = JSON.parse(JSON.stringify(committedDb));
        }
        const rows = db().BenhNhan.filter((b) => b.tai_khoan_id === taiKhoanId).map((b) => ({ id: b.id }));
        return { rowCount: rows.length, rows };
      }

      // Step 3: LichKhamBacSi lookup (+ FOR UPDATE OF l)
      if (s.includes('FROM "LichKhamBacSi" l')) {
        const lichId = params[0];
        if (s.includes("FOR UPDATE")) {
          await acquireLock(`Lich:${lichId}`, heldLocks);
          // Cập nhật view mới nhất của Lich và DatLichKham sau khi lấy lock
          const latest = JSON.parse(JSON.stringify(committedDb));
          if (txSnapshot) {
            txSnapshot.LichKhamBacSi = latest.LichKhamBacSi;
            txSnapshot.DatLichKham = latest.DatLichKham;
          }
        }
        const l = db().LichKhamBacSi.find((x) => x.id === lichId);
        if (!l) return { rowCount: 0, rows: [] };
        const bs = db().BacSi.find((x) => x.id === l.bac_si_id);
        const ck = db().ChuyenKhoa.find((x) => x.id === bs?.chuyen_khoa_id);
        const pk = db().PhongKham.find((x) => x.id === l.phong_kham_id);
        return {
          rowCount: 1,
          rows: [{
            id: l.id,
            bac_si_id: l.bac_si_id,
            phong_kham_id: l.phong_kham_id,
            trang_thai: l.trang_thai,
            so_slot_online: l.so_slot_online,
            so_slot_da_dat: l.so_slot_da_dat,
            ngay: l.ngay,
            gio_bat_dau: l.gio_bat_dau,
            giay_con_lai: l.giay_con_lai,
            bac_si_ten: bs?.ho_ten,
            cap_bac: bs?.cap_bac,
            muc_phi: bs?.muc_phi,
            chuyen_khoa_id: bs?.chuyen_khoa_id,
            ten_chuyen_khoa: ck?.ten_chuyen_khoa,
            ten_phong: pk?.ten_phong,
          }],
        };
      }

      // Step 4b: Kiểm tra trùng lịch
      if (s.includes('FROM "DatLichKham"') && s.includes("benh_nhan_id = $1") && s.includes("ngay_kham = $2::date")) {
        if (bypassAppDupCheckOnce) {
          bypassAppDupCheckOnce = false;
          return { rowCount: 0, rows: [] };
        }
        const [bnId, ngay, gio, statuses] = params;
        const hit = db().DatLichKham.find(
          (d) =>
            d.benh_nhan_id === bnId &&
            d.ngay_kham === ngay &&
            d.gio_kham === gio &&
            statuses.includes(d.trang_thai)
        );
        return hit ? { rowCount: 1, rows: [{ id: hit.id }] } : { rowCount: 0, rows: [] };
      }

      // Step 5: INSERT DatLichKham (kèm mô phỏng Partial Unique Index ux_datlichkham_benhnhan_khunggio_active)
      if (s.startsWith('INSERT INTO "DatLichKham"')) {
        const [ma, bnId, bsId, pkId, ckId, ngay, gio, tc, phi, st, qr] = params;
        const activeStatuses = ["DA_DAT", "DA_CHECK_IN"];
        if (activeStatuses.includes(st)) {
          const dup = db().DatLichKham.find(
            (d) =>
              d.benh_nhan_id === bnId &&
              d.ngay_kham === ngay &&
              d.gio_kham === gio &&
              activeStatuses.includes(d.trang_thai)
          );
          if (dup) {
            const err = new Error('duplicate key value violates unique constraint "ux_datlichkham_benhnhan_khunggio_active"');
            err.code = "23505";
            err.constraint = "ux_datlichkham_benhnhan_khunggio_active";
            throw err;
          }
        }
        const id = db().nextApptId++;
        db().DatLichKham.push({
          id,
          ma_dat_lich: ma,
          benh_nhan_id: bnId,
          bac_si_id: bsId,
          phong_kham_id: pkId,
          chuyen_khoa_id: ckId,
          ngay_kham: ngay,
          gio_kham: gio,
          trieu_chung: tc,
          phi_kham: phi,
          trang_thai: st,
          qr_code: qr,
        });
        return { rowCount: 1, rows: [{ id }] };
      }

      // Step 6: UPDATE LichKhamBacSi so_slot_da_dat + 1
      if (s.startsWith('UPDATE "LichKhamBacSi" SET so_slot_da_dat = COALESCE(so_slot_da_dat, 0) + 1')) {
        if (injectUpdateError) {
          throw new Error("Simulated DB failure on slot increment");
        }
        const l = db().LichKhamBacSi.find((x) => x.id === params[0]);
        l.so_slot_da_dat += 1;
        return { rowCount: 1, rows: [] };
      }

      // Hủy lịch (appointmentManage.controller.js)
      if (s.includes('FROM "DatLichKham" d') && s.includes("WHERE d.id = $1 AND d.benh_nhan_id = $2")) {
        const [id, bnId] = params;
        const d = db().DatLichKham.find((x) => x.id === id && x.benh_nhan_id === bnId);
        if (!d) return { rowCount: 0, rows: [] };
        return {
          rowCount: 1,
          rows: [{
            id: d.id,
            ma_dat_lich: d.ma_dat_lich,
            trang_thai: d.trang_thai,
            bac_si_id: d.bac_si_id,
            ngay_kham: d.ngay_kham,
            gio_kham: d.gio_kham,
            du_gio_huy: true,
          }],
        };
      }
      if (s.startsWith('UPDATE "DatLichKham" SET trang_thai = $1 WHERE id = $2 AND trang_thai = $3')) {
        datLichUpdateCalls += 1;
        if (injectDatLichSyncError) {
          throw new Error("Simulated DB failure on DatLichKham completion sync");
        }
        const [nextSt, id, expectedSt] = params;
        const d = db().DatLichKham.find((x) => x.id === id && x.trang_thai === expectedSt);
        if (d) d.trang_thai = nextSt;
        return { rowCount: d ? 1 : 0, rows: [] };
      }
      if (s.startsWith('UPDATE "DatLichKham" SET trang_thai = $1 WHERE id = $2')) {
        const d = db().DatLichKham.find((x) => x.id === params[1]);
        if (d) d.trang_thai = params[0];
        return { rowCount: d ? 1 : 0, rows: [] };
      }
      if (s.startsWith('UPDATE "LichKhamBacSi" SET so_slot_da_dat = GREATEST')) {
        const [bsId, ngay, gio] = params;
        const l = db().LichKhamBacSi.find(
          (x) => x.bac_si_id === bsId && x.ngay === ngay && x.gio_bat_dau === gio
        );
        if (!l) return { rowCount: 0, rows: [] };
        l.so_slot_da_dat = Math.max(l.so_slot_da_dat - 1, 0);
        return { rowCount: 1, rows: [] };
      }

      // --- Mock queries cho closeExamination (examination.controller.js) ---
      if (s.includes('SELECT id FROM "BacSi" WHERE tai_khoan_id = $1')) {
        const bs = db().BacSi.find((x) => x.tai_khoan_id === params[0]);
        return bs ? { rowCount: 1, rows: [{ id: bs.id }] } : { rowCount: 0, rows: [] };
      }
      if (s.includes('FROM "HoSoBenhAn" hs') && s.includes("FOR UPDATE OF hs")) {
        const hs = db().HoSoBenhAn.find((x) => x.id === params[0]);
        if (!hs) return { rowCount: 0, rows: [] };
        const hd = db().HangDoi.find((h) => h.id === hs.hang_doi_id);
        return {
          rowCount: 1,
          rows: [{
            id: hs.id,
            trang_thai: hs.trang_thai,
            hang_doi_id: hs.hang_doi_id,
            owner_bs_id: hs.bac_si_id ?? hd?.bac_si_id ?? null,
          }],
        };
      }
      if (s.includes('FROM "ChiDinhXetNghiem"') && s.includes("trang_thai <> $2")) {
        const [hoSoId, doneStatus] = params;
        const pending = db().ChiDinhXetNghiem.filter((c) => c.ho_so_id === hoSoId && c.trang_thai !== doneStatus);
        return { rowCount: pending.length, rows: pending };
      }
      if (s.startsWith('UPDATE "HoSoBenhAn" SET trang_thai = $1 WHERE id = $2')) {
        const hs = db().HoSoBenhAn.find((x) => x.id === params[1]);
        if (hs) hs.trang_thai = params[0];
        return { rowCount: hs ? 1 : 0, rows: [] };
      }
      if (s.startsWith('UPDATE "HangDoi" SET trang_thai = $1 WHERE id = $2 RETURNING dat_lich_id')) {
        const hd = db().HangDoi.find((x) => x.id === params[1]);
        if (!hd) return { rowCount: 0, rows: [] };
        hd.trang_thai = params[0];
        return { rowCount: 1, rows: [{ dat_lich_id: hd.dat_lich_id ?? null }] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
};

const app = require("../src/app");
const sign = (id, role = "Bệnh nhân") => jwt.sign({ id, role }, TEST_SECRET, { expiresIn: "1d" });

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
  committedDb = resetState();
  injectUpdateError = false;
  injectDatLichSyncError = false;
  datLichUpdateCalls = 0;
  bypassAppDupCheckOnce = false;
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
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const tokBn1 = sign(1, "Bệnh nhân");
  const tokBn2 = sign(2, "Bệnh nhân");
  const tokBs = sign(3, "Bác sĩ");

  try {
    console.log("=== KIỂM THỬ FIX 03 – APPOINTMENT INTEGRITY (MOCK TRANSACTIONAL DB) ===\n");

    // 1. Bệnh nhân đặt lịch lần đầu -> thành công
    await test("1. Bệnh nhân đặt lịch lần đầu -> 201 thành công", async () => {
      const r = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1, trieu_chung: "Đau đầu" });
      assert.strictEqual(r.status, 201);
      assert.strictEqual(r.data?.success, true);
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 1);
      assert.strictEqual(committedDb.DatLichKham.length, 1);
    });

    // 2. Bệnh nhân đặt lại đúng khung giờ đang hoạt động -> HTTP 409 DUPLICATE_APPOINTMENT
    await test("2. Đặt lại cùng khung giờ đang hoạt động (cùng BS & khác BS cùng giờ, cả DA_DAT và DA_CHECK_IN) -> 409", async () => {
      const r1 = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(r1.status, 201);

      // Đặt lại đúng lich_kham_id = 1
      const rDupSame = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(rDupSame.status, 409);
      assert.strictEqual(rDupSame.data?.code, "DUPLICATE_APPOINTMENT");

      // Đặt lich_kham_id = 2 (bác sĩ khác, nhưng trùng ngày 2026-12-10 + 08:00)
      const rDupOtherDoc = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 2 });
      assert.strictEqual(rDupOtherDoc.status, 409);
      assert.strictEqual(rDupOtherDoc.data?.code, "DUPLICATE_APPOINTMENT");

      // Đã check-in (DA_CHECK_IN) cũng vẫn bị chặn
      committedDb.DatLichKham[0].trang_thai = "DA_CHECK_IN";
      const rDupCheckedIn = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(rDupCheckedIn.status, 409);
      assert.strictEqual(rDupCheckedIn.data?.code, "DUPLICATE_APPOINTMENT");
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 1);
      assert.strictEqual(committedDb.LichKhamBacSi[1].so_slot_da_dat, 0);
    });

    // 3. Bệnh nhân đặt khung giờ khác -> thành công
    await test("3. Bệnh nhân đặt khung giờ khác trong cùng ngày -> 201 thành công", async () => {
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 })).status, 201);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 3 })).status, 201);
      assert.strictEqual(committedDb.DatLichKham.length, 2);
    });

    // 4. Hai bệnh nhân khác nhau đặt cùng khung giờ -> tuân thủ giới hạn slot
    await test("4. Hai bệnh nhân khác nhau đặt cùng khung giờ -> tuân thủ giới hạn so_slot_online", async () => {
      // Slot 4 có so_slot_online = 1
      const [a, b] = await Promise.all([
        callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 4 }),
        callApi("POST", "/api/appointments", tokBn2, { lich_kham_id: 4 }),
      ]);
      const statuses = [a.status, b.status].sort();
      assert.deepStrictEqual(statuses, [201, 409]);
      assert.strictEqual(committedDb.LichKhamBacSi.find((x) => x.id === 4).so_slot_da_dat, 1);
    });

    // 5 & 6. Hai request đồng thời của cùng bệnh nhân cho cùng khung giờ -> chỉ 1 thành công, không trừ thêm slot
    await test("5 & 6. Hai request đồng thời của cùng bệnh nhân -> đúng 1 thành công (201), 1 bị 409 DUPLICATE_APPOINTMENT, slot chỉ trừ 1", async () => {
      const [r1, r2] = await Promise.all([
        callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 }),
        callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 }),
      ]);
      const ok = [r1, r2].filter((x) => x.status === 201);
      const dup = [r1, r2].filter((x) => x.status === 409);
      assert.strictEqual(ok.length, 1);
      assert.strictEqual(dup.length, 1);
      assert.strictEqual(dup[0].data?.code, "DUPLICATE_APPOINTMENT");
      assert.strictEqual(committedDb.DatLichKham.length, 1);
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 1);
    });

    // 7. Lịch đã hủy -> cho phép đặt lại cùng khung giờ
    await test("7. Lịch đã hủy (DA_HUY) -> hoàn trả slot và cho phép đặt lại cùng khung giờ", async () => {
      const created = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(created.status, 201);
      const apptId = created.data.data.appointment.id;

      const cancel = await callApi("PATCH", `/api/appointments/${apptId}/cancel`, tokBn1);
      assert.strictEqual(cancel.status, 200);
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 0);

      const rebook = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(rebook.status, 201);
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 1);
    });

    // 8. Lịch đã hoàn tất (HOAN_THANH) hoặc quá hạn (QUA_HAN_CHECK_IN) -> không bị chặn sai nghiệp vụ
    await test("8. Lịch đã hoàn tất (HOAN_THANH) -> không bị chặn sai nghiệp vụ", async () => {
      const r1 = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(r1.status, 201);
      committedDb.DatLichKham[0].trang_thai = "HOAN_THANH";

      const r2 = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(r2.status, 201);
      assert.strictEqual(committedDb.DatLichKham.length, 2);
    });

    // 9. Lỗi Database giữa transaction -> rollback đầy đủ
    await test("9. Lỗi Database giữa transaction -> rollback đầy đủ, không lưu DatLichKham, không tăng slot", async () => {
      injectUpdateError = true;
      const r = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(r.status, 500);
      assert.strictEqual(committedDb.DatLichKham.length, 0);
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 0);
    });

    // 10. Các luồng đặt lịch hiện có & fallback 23505 không bị breaking change
    await test("10. Validation, phân quyền, overbooking và fallback 23505 không bị breaking change", async () => {
      assert.strictEqual((await callApi("POST", "/api/appointments", null, { lich_kham_id: 1 })).status, 401);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBs, { lich_kham_id: 1 })).status, 403);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: "abc" })).status, 400);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 999999 })).status, 404);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 5 })).status, 409);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 6 })).status, 400);
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 7 })).status, 400);

      // Kiểm tra fallback bắt 23505 từ Partial Unique Index ở DB
      assert.strictEqual((await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 })).status, 201);
      bypassAppDupCheckOnce = true;
      const rIdx = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(rIdx.status, 409);
      assert.strictEqual(rIdx.data?.code, "DUPLICATE_APPOINTMENT");
      assert.strictEqual(committedDb.LichKhamBacSi[0].so_slot_da_dat, 1);
    });

    // --- FIX 03B: ĐỒNG BỘ HOAN_THANH KHI ĐÓNG HỒ SƠ KHÁM ---
    await test("11. Online closeExamination: HoSoBenhAn/HangDoi -> DA_XONG, DatLichKham -> HOAN_THANH, đặt lại được khung giờ", async () => {
      const r1 = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(r1.status, 201);
      const apptId = r1.data.data.appointment.id;
      committedDb.DatLichKham[0].trang_thai = "DA_CHECK_IN";

      // Thêm 1 lịch khác không liên quan (DA_DAT) để đảm bảo không bị đụng
      committedDb.DatLichKham.push({
        id: 2001, ma_dat_lich: "DL-OTHER", benh_nhan_id: 102, bac_si_id: 201,
        ngay_kham: "2026-12-10", gio_kham: "08:00:00", trang_thai: "DA_DAT",
      });
      committedDb.HangDoi.push({ id: 501, dat_lich_id: apptId, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });
      committedDb.HoSoBenhAn.push({ id: 601, hang_doi_id: 501, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });

      const closeRes = await callApi("POST", "/api/examinations/601/close", tokBs);
      assert.strictEqual(closeRes.status, 200);
      assert.deepStrictEqual(closeRes.data, {
        success: true,
        message: "Đã đóng hồ sơ khám bệnh",
        data: { ho_so_id: 601, hang_doi_id: 501, trang_thai: "DA_XONG" },
      });
      assert.strictEqual(committedDb.HoSoBenhAn[0].trang_thai, "DA_XONG");
      assert.strictEqual(committedDb.HangDoi[0].trang_thai, "DA_XONG");
      assert.strictEqual(committedDb.DatLichKham[0].trang_thai, "HOAN_THANH");
      assert.strictEqual(committedDb.DatLichKham[1].trang_thai, "DA_DAT");

      // Sau khi HOAN_THANH và còn thời gian hợp lệ, bệnh nhân đặt lại cùng khung giờ thành công
      const rebook = await callApi("POST", "/api/appointments", tokBn1, { lich_kham_id: 1 });
      assert.strictEqual(rebook.status, 201);
    });

    await test("12. Offline closeExamination (dat_lich_id = null): thành công, không update DatLichKham", async () => {
      committedDb.HangDoi.push({ id: 502, dat_lich_id: null, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });
      committedDb.HoSoBenhAn.push({ id: 602, hang_doi_id: 502, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });

      const closeRes = await callApi("POST", "/api/examinations/602/close", tokBs);
      assert.strictEqual(closeRes.status, 200);
      assert.strictEqual(committedDb.HoSoBenhAn[0].trang_thai, "DA_XONG");
      assert.strictEqual(committedDb.HangDoi[0].trang_thai, "DA_XONG");
      assert.strictEqual(datLichUpdateCalls, 0);
    });

    await test("13. Lỗi UPDATE DatLichKham khi closeExamination -> rollback toàn bộ (HoSoBenhAn & HangDoi giữ nguyên)", async () => {
      committedDb.DatLichKham.push({
        id: 2002, ma_dat_lich: "DL-SYNC-ERR", benh_nhan_id: 101, bac_si_id: 201,
        ngay_kham: "2026-12-10", gio_kham: "08:00:00", trang_thai: "DA_CHECK_IN",
      });
      committedDb.HangDoi.push({ id: 503, dat_lich_id: 2002, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });
      committedDb.HoSoBenhAn.push({ id: 603, hang_doi_id: 503, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });

      injectDatLichSyncError = true;
      const closeRes = await callApi("POST", "/api/examinations/603/close", tokBs);
      assert.strictEqual(closeRes.status, 500);
      assert.strictEqual(committedDb.HoSoBenhAn[0].trang_thai, "DANG_KHAM");
      assert.strictEqual(committedDb.HangDoi[0].trang_thai, "DANG_KHAM");
      assert.strictEqual(committedDb.DatLichKham[0].trang_thai, "DA_CHECK_IN");
    });

    await test("14. Các luồng closeExamination hiện tại (403/404/409 LAB_ORDER_PENDING) không bị breaking change", async () => {
      assert.strictEqual((await callApi("POST", "/api/examinations/604/close", tokBn1)).status, 403);
      assert.strictEqual((await callApi("POST", "/api/examinations/9999/close", tokBs)).status, 404);

      committedDb.HoSoBenhAn.push({ id: 604, hang_doi_id: null, benh_nhan_id: 101, bac_si_id: 201, trang_thai: "DANG_KHAM" });
      committedDb.ChiDinhXetNghiem.push({ id: 701, ho_so_id: 604, trang_thai: "CHO_XU_LY" });
      const pendingRes = await callApi("POST", "/api/examinations/604/close", tokBs);
      assert.strictEqual(pendingRes.status, 409);
      assert.strictEqual(pendingRes.data?.code, "LAB_ORDER_PENDING");
    });

    console.log(`\n=== TỔNG KẾT TEST FIX 03: ${passed} PASS, ${failed} FAIL ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
})();
