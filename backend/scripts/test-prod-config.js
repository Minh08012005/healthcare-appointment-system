const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { pathToFileURL } = require("url");

const REPO_ROOT = path.resolve(__dirname, "../..");
const SERVER_PATH = path.resolve(__dirname, "../server.js");
const CLIENT_JS_URL = pathToFileURL(path.join(REPO_ROOT, "frontend/src/api/client.js")).href;

const BASE_PROD_ENV = {
  NODE_ENV: "production",
  PORT: "0",
  DATABASE_URL: "postgresql://u:p@ep-mock-host.aws.neon.tech/neondb?sslmode=require",
  JWT_SECRET: "a".repeat(64),
  CORS_ORIGINS: "https://medicare.vercel.app,https://medicare-preview.vercel.app/",
  SUPABASE_URL: "https://mock-project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "mock-service-role-key",
  SUPABASE_STORAGE_BUCKET: "lab-results",
  ENABLE_C3_BACKGROUND: "false",
};

let passed = 0;
let failed = 0;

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

function runServerStartupCheck(extraEnv = {}) {
  const code = `
    const { validateStartupConfig } = require(${JSON.stringify(SERVER_PATH)});
    validateStartupConfig();
    console.log("STARTUP_VALID");
  `;
  return spawnSync(process.execPath, ["-e", code], {
    env: {
      ...process.env,
      ...BASE_PROD_ENV,
      ...extraEnv,
    },
    encoding: "utf8",
  });
}

function withEnv(tempEnv, fn) {
  const prev = {};
  for (const k of Object.keys(tempEnv)) {
    prev[k] = process.env[k];
    if (tempEnv[k] === undefined) delete process.env[k];
    else process.env[k] = tempEnv[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(tempEnv)) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
}

(async () => {
  console.log("=== KIỂM THỬ FIX 04 – PRODUCTION CONFIGURATION ===\n");

  // 1. Thiếu SUPABASE_URL hoặc SERVICE_ROLE_KEY (hoặc thiếu cả 2) trong production -> startup thất bại
  await test("1. Thiếu SUPABASE_URL / SERVICE_ROLE_KEY trong NODE_ENV=production -> startup thất bại, không fallback local", () => {
    for (const bad of [
      { SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" },
      { SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "key" },
      { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "" },
      { SUPABASE_URL: "ftp://bad-url", SUPABASE_SERVICE_ROLE_KEY: "key" },
    ]) {
      const res = runServerStartupCheck(bad);
      assert.notStrictEqual(res.status, 0, `Expected failure for ${JSON.stringify(bad)}`);
      assert(!res.stdout.includes("STARTUP_VALID"));
    }
  });

  // 2. Thiếu DATABASE_URL hoặc JWT_SECRET -> startup thất bại
  await test("2. Thiếu DATABASE_URL hoặc JWT_SECRET trong NODE_ENV=production -> startup thất bại", () => {
    for (const bad of [
      { DATABASE_URL: "" },
      { DATABASE_URL: "not-a-url" },
      { JWT_SECRET: "" },
      { JWT_SECRET: "   " },
    ]) {
      const res = runServerStartupCheck(bad);
      assert.notStrictEqual(res.status, 0, `Expected failure for ${JSON.stringify(bad)}`);
    }
  });

  // 3. CORS_ORIGINS sai hoặc trống -> startup thất bại & không mở mặc định localhost
  await test("3. CORS_ORIGINS sai, trống hoặc wildcard * -> không mở mặc định localhost", async () => {
    for (const bad of [
      { CORS_ORIGINS: "" },
      { CORS_ORIGINS: "*" },
      { CORS_ORIGINS: "https://medicare.vercel.app,*" },
      { CORS_ORIGINS: "not-an-origin" },
    ]) {
      const res = runServerStartupCheck(bad);
      assert.notStrictEqual(res.status, 0, `Expected failure for ${JSON.stringify(bad)}`);
    }

    const app = require("../src/app");
    assert.deepStrictEqual(app.parseCorsOrigins("", { isProduction: true }), []);
    assert.deepStrictEqual(app.parseCorsOrigins("*", { isProduction: true }), []);
    assert.deepStrictEqual(
      app.parseCorsOrigins("https://a.vercel.app/, https://b.vercel.app", { isProduction: true }),
      ["https://a.vercel.app", "https://b.vercel.app"]
    );
    // Development vẫn giữ mặc định localhost:5173
    assert.deepStrictEqual(app.parseCorsOrigins("", { isProduction: false }), ["http://localhost:5173"]);

    // Kiểm tra middleware CORS thực tế trên Express app khi NODE_ENV=production & CORS_ORIGINS=""
    await withEnv({ NODE_ENV: "production", CORS_ORIGINS: "" }, async () => {
      const srv = http.createServer(app);
      await new Promise((r) => srv.listen(0, "127.0.0.1", r));
      try {
        const port = srv.address().port;
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
          headers: { Origin: "http://localhost:5173" },
        });
        assert.strictEqual(r.headers.get("access-control-allow-origin"), null);
      } finally {
        await new Promise((r) => srv.close(r));
      }
    });
  });

  // 4. Đầy đủ cấu hình production -> khởi động hợp lệ
  await test("4. Đầy đủ cấu hình production -> startup hợp lệ, CORS khớp Vercel, /api/health -> 200", async () => {
    const res = runServerStartupCheck();
    assert.strictEqual(res.status, 0, res.stderr);
    assert(res.stdout.includes("STARTUP_VALID"));

    await withEnv(BASE_PROD_ENV, async () => {
      const { startServer } = require("../server");
      const { getStorageMode } = require("../src/utils/labResultFile");
      assert.strictEqual(getStorageMode(), "supabase:lab-results");
      const srv = startServer();
      try {
        const port = srv.address().port;
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, {
          headers: { Origin: "https://medicare.vercel.app" },
        });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get("access-control-allow-origin"), "https://medicare.vercel.app");
      } finally {
        await new Promise((r) => srv.close(r));
      }
    });
  });

  // 5. Development không có Supabase -> local storage vẫn hoạt động
  await test("5. Development không có Supabase -> local storage hoạt động bình thường", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "medicare-dev-upload-"));
    try {
      await withEnv(
        {
          NODE_ENV: "development",
          UPLOAD_DIR: tmpDir,
          SUPABASE_URL: "",
          SUPABASE_SERVICE_ROLE_KEY: "",
        },
        async () => {
          // Nạp lại module với UPLOAD_DIR mới
          const modPath = require.resolve("../src/utils/labResultFile");
          delete require.cache[modPath];
          const labFile = require("../src/utils/labResultFile");
          assert(labFile.getStorageMode().startsWith("local:"));
          const key = await labFile.saveResultFile(12, Buffer.from("%PDF-1.4\n%test-content"), "pdf");
          assert(key.startsWith("lab-results/kqxn-12-"));
          const readBack = await labFile.readStoredFile(key);
          assert(readBack && readBack.toString("latin1").startsWith("%PDF-1.4"));
          await labFile.removeStoredFile(key);
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 6, 7, 8, 10: Kiểm tra Frontend client.js (ESM)
  const clientMod = await import(CLIENT_JS_URL);

  await test("6. Frontend production không chấp nhận localhost / 127.0.0.1 và bundle dist không chứa secret/localhost:3000", async () => {
    const prodEmpty = clientMod.resolveApiBaseUrl("", false);
    assert.strictEqual(prodEmpty.url, "");
    assert(prodEmpty.error.includes("VITE_API_URL"));

    for (const bad of ["http://localhost:3000", "http://127.0.0.1:3000", "ftp://bad.com", "not-a-url"]) {
      const r = clientMod.resolveApiBaseUrl(bad, false);
      assert.strictEqual(r.url, "", `Expected rejection for ${bad}`);
      assert(r.error);
    }

    const okProd = clientMod.resolveApiBaseUrl("https://medicare-api.onrender.com/", false);
    assert.strictEqual(okProd.url, "https://medicare-api.onrender.com");
    assert.strictEqual(okProd.error, null);

    // Local dev vẫn dùng được localhost:3000
    const okDev = clientMod.resolveApiBaseUrl("", true, "http://localhost:3000");
    assert.strictEqual(okDev.url, "http://localhost:3000");

    // Kiểm tra bundle dist nếu đã build
    const distAssetsDir = path.join(REPO_ROOT, "frontend/dist/assets");
    if (fs.existsSync(distAssetsDir)) {
      const jsFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith(".js"));
      const combined = jsFiles.map((f) => fs.readFileSync(path.join(distAssetsDir, f), "utf8")).join("\n");
      assert(!combined.includes("localhost:3000"), "Bundle production không được chứa localhost:3000");
      assert(!combined.includes("SUPABASE_SERVICE_ROLE_KEY"), "Bundle không được chứa SUPABASE_SERVICE_ROLE_KEY");
    }
  });

  await test("7. GET xử lý lỗi mạng / 503 cold start hợp lý (retry 1 lần và message thân thiện)", async () => {
    // 7a. Lần 1 gặp 503 (cold start), lần 2 thành công 200
    let calls = 0;
    const resOk = await clientMod.request("/api/health", {
      baseUrl: "https://medicare-api.onrender.com",
      isDev: false,
      retryDelayMs: 1,
      tokenProvider: () => "tok-123",
      fetchImpl: async (_url, opts) => {
        calls += 1;
        assert.strictEqual(opts.headers.Authorization, "Bearer tok-123");
        if (calls === 1) {
          return { status: 503, ok: false, json: async () => null };
        }
        return { status: 200, ok: true, json: async () => ({ success: true, data: { status: "ok" } }) };
      },
    });
    assert.strictEqual(calls, 2);
    assert.strictEqual(resOk.success, true);

    // 7b. Lỗi mạng kéo dài cả 2 lần -> message thân thiện production
    let netCalls = 0;
    await assert.rejects(
      () =>
        clientMod.request("/api/health", {
          baseUrl: "https://medicare-api.onrender.com",
          isDev: false,
          retryDelayMs: 1,
          tokenProvider: () => null,
          fetchImpl: async () => {
            netCalls += 1;
            throw new TypeError("Failed to fetch");
          },
        }),
      (err) => {
        assert.strictEqual(netCalls, 2);
        assert(!err.message.includes("Backend đã chạy chưa"));
        assert(err.message.includes("khởi động"));
        return true;
      }
    );
  });

  await test("8. POST / PUT / PATCH / DELETE KHÔNG tự động retry khi gặp lỗi mạng hoặc 503", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      let calls = 0;
      await assert.rejects(
        () =>
          clientMod.request("/api/appointments", {
            method,
            body: { x: 1 },
            baseUrl: "https://medicare-api.onrender.com",
            isDev: false,
            retryDelayMs: 1,
            tokenProvider: () => "tok",
            fetchImpl: async () => {
              calls += 1;
              return { status: 503, ok: false, json: async () => null };
            },
          }),
        (err) => err.status === 503
      );
      assert.strictEqual(calls, 1, `${method} không được phép retry`);
    }
  });

  await test("9. Không ảnh hưởng luồng upload/download Supabase Storage (mock fetch) & security headers", async () => {
    const prevFetch = global.fetch;
    const storedObjects = new Map();
    global.fetch = async (url, opts = {}) => {
      const sUrl = String(url);
      if (sUrl.includes("/storage/v1/object/lab-results/") && opts.method === "POST") {
        assert.strictEqual(opts.headers.apikey, BASE_PROD_ENV.SUPABASE_SERVICE_ROLE_KEY);
        const key = sUrl.split("/storage/v1/object/lab-results/")[1];
        storedObjects.set(decodeURIComponent(key), Buffer.from(opts.body));
        return { ok: true, status: 200, text: async () => "{}" };
      }
      if (sUrl.includes("/storage/v1/object/lab-results/") && opts.method === "GET") {
        const key = decodeURIComponent(sUrl.split("/storage/v1/object/lab-results/")[1]);
        const buf = storedObjects.get(key);
        if (!buf) return { ok: false, status: 404 };
        return { ok: true, status: 200, arrayBuffer: async () => buf };
      }
      throw new Error(`Unexpected fetch URL: ${sUrl}`);
    };

    try {
      await withEnv(BASE_PROD_ENV, async () => {
        const modPath = require.resolve("../src/utils/labResultFile");
        delete require.cache[modPath];
        const labFile = require("../src/utils/labResultFile");
        const payload = Buffer.from("%PDF-1.7\n%mock-lab-result");
        const key = await labFile.saveResultFile(88, payload, "pdf");
        assert(/^lab-results\/kqxn-88-\d+-[0-9a-f]{12}\.pdf$/.test(key));

        let sentStatus = null;
        let sentHeaders = null;
        let sentBody = null;
        const fakeRes = {
          set(h) { sentHeaders = h; },
          status(code) { sentStatus = code; return this; },
          send(body) { sentBody = body; return this; },
          json(body) { sentBody = body; return this; },
        };
        await labFile.sendResultFile(fakeRes, key, 88);
        assert.strictEqual(sentStatus, 200);
        assert.strictEqual(sentHeaders["Content-Type"], "application/pdf");
        assert.strictEqual(sentHeaders["X-Content-Type-Options"], "nosniff");
        assert.strictEqual(sentHeaders["Cache-Control"], "private, no-store");
        assert(Buffer.isBuffer(sentBody) && sentBody.equals(payload));
      });
    } finally {
      global.fetch = prevFetch;
    }
  });

  await test("10. Lỗi cold start (503 hoặc network error) KHÔNG mang status 401/403 -> không làm mất token", async () => {
    // 10a. Khi 503 từ Render cold start -> err.status = 503 (AuthProvider chỉ clearToken khi 401/403)
    await assert.rejects(
      () =>
        clientMod.request("/api/auth/me", {
          baseUrl: "https://medicare-api.onrender.com",
          isDev: false,
          retryDelayMs: 1,
          tokenProvider: () => "saved-jwt-token",
          fetchImpl: async () => ({ status: 503, ok: false, json: async () => null }),
        }),
      (err) => err.status === 503 && err.status !== 401 && err.status !== 403
    );

    // 10b. Kiểm tra quy tắc AuthProvider.jsx giữ nguyên: chỉ clearToken khi err?.status === 401 || err?.status === 403
    const authProviderSrc = fs.readFileSync(
      path.join(REPO_ROOT, "frontend/src/auth/AuthProvider.jsx"),
      "utf8"
    );
    assert(authProviderSrc.includes("err?.status === 401 || err?.status === 403"));
  });

  console.log(`\n=== TỔNG KẾT TEST FIX 04: ${passed} PASS, ${failed} FAIL ===`);
  if (failed > 0) process.exitCode = 1;
})();
