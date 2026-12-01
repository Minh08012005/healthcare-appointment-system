import { useEffect, useId, useRef } from "react";
import Button from "./Button";
import Notice from "./Notice";
import "./ConfirmModal.css";

function ModalIcon({ variant }) {
  if (variant === "danger") {
    return (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.9" />
      <path d="M12 8v4m0 4h.01" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export default function ConfirmModal({
  open,
  title,
  description,
  warning,
  error,
  confirmLabel = "Xác nhận",
  cancelLabel = "Hủy bỏ",
  variant = "primary",
  loading = false,
  onConfirm,
  onCancel,
  children,
}) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    cancelRef.current?.focus();

    const onKeyDown = (e) => {
      if (e.key === "Escape" && !loading && onCancel) {
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const handleBackdropClick = () => {
    if (!loading && onCancel) onCancel();
  };

  return (
    <div className="ui-confirm-backdrop" onClick={handleBackdropClick} role="presentation">
      <div
        className="ui-confirm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ui-confirm__header">
          <span className={`ui-confirm__icon ui-confirm__icon--${variant}`}>
            <ModalIcon variant={variant} />
          </span>
          <div className="ui-confirm__headings">
            <h2 id={titleId} className="ui-confirm__title">
              {title}
            </h2>
            {description && (
              <p id={descId} className="ui-confirm__desc">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            className="ui-confirm__close"
            onClick={handleBackdropClick}
            disabled={loading}
            aria-label="Đóng hộp thoại"
          >
            ×
          </button>
        </div>

        {(warning || error || children) && (
          <div className="ui-confirm__body">
            {children}
            {warning && (
              <Notice variant="warning" className="ui-confirm__notice">
                {warning}
              </Notice>
            )}
            {error && (
              <Notice variant="error" className="ui-confirm__notice">
                {error}
              </Notice>
            )}
          </div>
        )}

        <div className="ui-confirm__footer">
          <Button
            ref={cancelRef}
            variant="outline"
            type="button"
            onClick={handleBackdropClick}
            disabled={loading}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={variant === "danger" ? "danger" : "primary"}
            type="button"
            loading={loading}
            disabled={loading}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
