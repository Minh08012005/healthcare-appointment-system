import { useEffect, useId } from "react";

export default function AdminModal({
  title,
  onClose,
  disabled = false,
  maxWidth,
  children,
  footer,
}) {
  const titleId = useId();

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !disabled && onClose) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [disabled, onClose]);

  const handleBackdropClick = () => {
    if (!disabled && onClose) onClose();
  };

  return (
    <div
      className="admin-modal-backdrop"
      onClick={handleBackdropClick}
      role="presentation"
    >
      <div
        className="admin-modal"
        style={maxWidth ? { maxWidth } : undefined}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="admin-modal__header">
          <h2 id={titleId} className="admin-modal__title">
            {title}
          </h2>
          <button
            type="button"
            className="admin-modal__close"
            onClick={handleBackdropClick}
            disabled={disabled}
            aria-label="Đóng"
          >
            ×
          </button>
        </div>
        {children}
        {footer && <div className="admin-modal__footer">{footer}</div>}
      </div>
    </div>
  );
}
