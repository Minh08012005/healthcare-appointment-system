// API client dùng chung: mọi Page/Component gọi Backend qua file này.
import { getToken } from "../auth/tokenStorage.js";

const RAW_VITE_API_URL = import.meta.env ? import.meta.env.VITE_API_URL || "" : "";
const IS_DEV = import.meta.env ? Boolean(import.meta.env.DEV) : false;
const DEV_FALLBACK_URL = IS_DEV ? "http://localhost:3000" : "";
const RETRYABLE_STATUSES = new Set([502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 45000;
const UPLOAD_TIMEOUT_MS = 60000;
const GET_RETRY_DELAY_MS = 1500;

export function resolveApiBaseUrl(rawUrl, isDev = IS_DEV, devFallback = DEV_FALLBACK_URL) {
    const cleaned = String(rawUrl || "").trim().replace(/\/+$/, "");
    if (!cleaned) {
        if (isDev && devFallback) return { url: devFallback, error: null };
        return {
            url: "",
            error: "Chưa cấu hình VITE_API_URL cho môi trường production.",
        };
    }

    let parsed;
    try {
        parsed = new URL(cleaned);
    } catch {
        return {
            url: "",
            error: "VITE_API_URL không đúng định dạng URL.",
        };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return {
            url: "",
            error: "VITE_API_URL phải sử dụng giao thức http hoặc https.",
        };
    }

    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
        host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    if (!isDev && isLocalHost) {
        return {
            url: "",
            error: "VITE_API_URL không được phép trỏ tới localhost hoặc 127.0.0.1 trong môi trường production.",
        };
    }

    return { url: cleaned, error: null };
}

const resolvedBase = resolveApiBaseUrl(RAW_VITE_API_URL, IS_DEV);
const BASE_URL = resolvedBase.url;
const BASE_URL_ERROR = resolvedBase.error;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const networkErrorMessage = (isDev) =>
    isDev
        ? "Không kết nối được tới Backend. Kiểm tra Backend đã chạy chưa."
        : "Không kết nối được tới máy chủ. Hệ thống có thể đang khởi động lại, vui lòng thử lại sau giây lát.";

export async function request(
    path,
    {
        method = "GET",
        body,
        responseType = "json",
        baseUrl = BASE_URL,
        baseUrlError = BASE_URL_ERROR,
        isDev = IS_DEV,
        fetchImpl = fetch,
        timeoutMs,
        retryDelayMs = GET_RETRY_DELAY_MS,
        tokenProvider = getToken,
    } = {},
) {
    if (!baseUrl) {
        throw new Error(
            baseUrlError || "Chưa cấu hình VITE_API_URL cho môi trường production.",
        );
    }

    const normalizedMethod = String(method || "GET").toUpperCase();
    const canRetryGet = normalizedMethod === "GET";
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const effectiveTimeout = timeoutMs ?? (isForm ? UPLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);

    const headers = isForm ? {} : { "Content-Type": "application/json" };
    const token = tokenProvider();
    if (token) headers.Authorization = `Bearer ${token}`;

    let response;
    const maxAttempts = canRetryGet ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), effectiveTimeout) : null;

        try {
            response = await fetchImpl(`${baseUrl}${path}`, {
                method: normalizedMethod,
                headers,
                body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
                ...(controller ? { signal: controller.signal } : {}),
            });
        } catch {
            if (canRetryGet && attempt + 1 < maxAttempts) {
                if (retryDelayMs > 0) await sleep(retryDelayMs);
                continue;
            }
            throw new Error(networkErrorMessage(isDev));
        } finally {
            if (timer) clearTimeout(timer);
        }

        if (canRetryGet && RETRYABLE_STATUSES.has(response.status) && attempt + 1 < maxAttempts) {
            if (retryDelayMs > 0) await sleep(retryDelayMs);
            continue;
        }
        break;
    }

    // C5-04: tải file cần token -> trả Blob; lỗi vẫn đọc JSON như cũ
    if (responseType === "blob" && response.ok) return response.blob();

    const data = await response.json().catch(() => null);

    if (!response.ok) {
        const fallbackMsg = RETRYABLE_STATUSES.has(response.status)
            ? "Máy chủ đang khởi động lại hoặc tạm thời gián đoạn, vui lòng thử lại sau giây lát."
            : `Backend trả về lỗi ${response.status}`;
        const error = new Error(data?.message || fallbackMsg);
        error.status = response.status;
        error.code = data?.code; // C3-02: TOO_EARLY / TOO_LATE / INVALID_STATE
        error.data = data?.data;
        throw error;
    }

    return data;
}

export const apiClient = {
    get: (path) => request(path),
    post: (path, body) => request(path, { method: "POST", body }),
    put: (path, body) => request(path, { method: "PUT", body }),
    patch: (path, body) => request(path, { method: "PATCH", body }),
    delete: (path) => request(path, { method: "DELETE" }),
    getBlob: (path) => request(path, { responseType: "blob" }),
};