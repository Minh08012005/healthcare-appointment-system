import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ToastContext } from "./ToastContext";
import "./Toast.css";

const MAX_TOASTS = 4;

const DEFAULT_DURATION = {
  success: 4000,
  info: 4000,
  warning: 5500,
  error: 6000,
};

function ToastIcon({ type }) {
  if (type === "success") {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M6.8 10.2l2.1 2.1 4.4-4.4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (type === "warning") {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 3.2L17.8 16.5H2.2L10 3.2z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M10 8v4m0 2.5h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (type === "error") {
    return (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M12.5 7.5l-5 5m0-5l5 5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 9v5m0-7.5h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export default function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());
  const nextIdRef = useRef(1);

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const show = useCallback(
    ({ type = "info", title = "", message = "", duration } = {}) => {
      if (!title && !message) return null;
      const id = nextIdRef.current++;
      const ms = duration ?? DEFAULT_DURATION[type] ?? 4000;

      setToasts((prev) => {
        const next = [...prev, { id, type, title, message }];
        if (next.length > MAX_TOASTS) {
          const removed = next.slice(0, next.length - MAX_TOASTS);
          removed.forEach((item) => {
            const oldTimer = timersRef.current.get(item.id);
            if (oldTimer) {
              clearTimeout(oldTimer);
              timersRef.current.delete(item.id);
            }
          });
          return next.slice(next.length - MAX_TOASTS);
        }
        return next;
      });

      if (ms > 0) {
        const timer = setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, ms);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    []
  );

  const api = useMemo(
    () => ({
      show,
      dismiss,
      success: (message, opts = {}) =>
        show({ type: "success", message, ...opts }),
      error: (message, opts = {}) =>
        show({ type: "error", message, ...opts }),
      warning: (message, opts = {}) =>
        show({ type: "warning", message, ...opts }),
      info: (message, opts = {}) =>
        show({ type: "info", message, ...opts }),
    }),
    [show, dismiss]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {toasts.length > 0 && (
        <div className="ui-toast-stack" aria-label="Thông báo hệ thống">
          {toasts.map((t) => {
            const isAlert = t.type === "error" || t.type === "warning";
            return (
              <div
                key={t.id}
                className={`ui-toast ui-toast--${t.type}`}
                role={isAlert ? "alert" : "status"}
                aria-live={isAlert ? "assertive" : "polite"}
              >
                <span className="ui-toast__icon">
                  <ToastIcon type={t.type} />
                </span>
                <div className="ui-toast__content">
                  {t.title && <strong className="ui-toast__title">{t.title}</strong>}
                  {t.message && <p className="ui-toast__msg">{t.message}</p>}
                </div>
                <button
                  type="button"
                  className="ui-toast__close"
                  onClick={() => dismiss(t.id)}
                  aria-label="Đóng thông báo"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
}
