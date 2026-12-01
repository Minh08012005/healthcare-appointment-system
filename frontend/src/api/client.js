// API client dùng chung: mọi Page/Component gọi Backend qua file này.
import { getToken } from "../auth/tokenStorage";

const rawApiUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
const BASE_URL = rawApiUrl || (import.meta.env.DEV ? "http://localhost:3000" : "");

async function request(path, { method = "GET", body, responseType = "json" } = {}) {
    if (!BASE_URL) {
        throw new Error(
            "Chưa cấu hình VITE_API_URL cho môi trường production.",
        );
    }

    let response;

    // C5-04: FormData (upload file) để trình duyệt tự set multipart boundary
    const isForm = body instanceof FormData;
    const headers = isForm ? {} : { "Content-Type": "application/json" };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    try {
        response = await fetch(`${BASE_URL}${path}`, {
            method,
            headers,
            body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
        });
    } catch {
        throw new Error(
            "Không kết nối được tới Backend. Kiểm tra Backend đã chạy chưa.",
        );
    }

    // C5-04: tải file cần token -> trả Blob; lỗi vẫn đọc JSON như cũ
    if (responseType === "blob" && response.ok) return response.blob();

    const data = await response.json().catch(() => null);

    if (!response.ok) {
        const error = new Error(
            data?.message || `Backend trả về lỗi ${response.status}`,
        );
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