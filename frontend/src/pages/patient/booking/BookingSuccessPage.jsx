import { useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { QRCodeCanvas } from "qrcode.react";
import BookingIcon from "./BookingIcons";
import { BOOKING_PATHS } from "./bookingPaths";
import { formatDate, formatFee, formatTime } from "./bookingFormat";
import { useBooking } from "../../../booking/useBooking";
import { useToast } from "../../../components/ui/useToast";
import "./booking.css";

// BN13 — Đặt lịch thành công + QR (dữ liệu lấy từ response C2-06)
function BookingSuccessPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { result, resetBooking } = useBooking();
  const qrRef = useRef(null);
  const [copied, setCopied] = useState(false);

  // F5 / vào thẳng URL: không có kết quả đặt lịch -> về trang chủ bệnh nhân
  if (!result?.appointment) {
    return <Navigate to={BOOKING_PATHS.home} replace />;
  }

  const { appointment, doctor, specialty, room } = result;

  const goTo = (path) => {
    resetBooking();
    navigate(path, { replace: true });
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(appointment.ma_dat_lich);
      setCopied(true);
      toast.success("Đã sao chép mã phiếu hẹn.");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.warning("Trình duyệt không cho phép sao chép tự động. Vui lòng sao chép thủ công.");
    }
  };

  const handleSaveQr = () => {
    const canvas = qrRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `${appointment.ma_dat_lich}.png`;
    link.click();
  };

  return (
    <div className="booking">
      <header className="bk-result-header">
        <h1>Kết quả đặt lịch</h1>
      </header>

      <main className="booking__main">
        <div className="bk-success">
          <span className="bk-success-icon">
            <BookingIcon name="check" size={28} />
          </span>
          <h2>Đặt lịch thành công</h2>
          <p>
            <BookingIcon name="qr" size={13} />
            Hãy xuất trình mã QR phiếu hẹn khi đến tiếp đón tại bệnh viện
          </p>
        </div>

        <section className="bk-card bk-ticket">
          <span className="bk-ticket-tag">PHIẾU TIẾP ĐÓN ĐIỆN TỬ</span>
          <div className="bk-qr-box">
            {appointment.qr_code ? (
              <QRCodeCanvas
                ref={qrRef}
                value={appointment.qr_code}
                size={160}
                level="M"
                fgColor="#000000"
                bgColor="#ffffff"
                marginSize={4}
              />
            ) : (
              <p className="bk-muted">Chưa có mã QR.</p>
            )}
          </div>
          <small className="bk-muted">Mã phiếu hẹn</small>
          <div className="bk-code-row">
            <strong className="bk-code">{appointment.ma_dat_lich}</strong>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Sao chép mã lịch hẹn"
              title="Sao chép mã lịch hẹn"
            >
              <BookingIcon name={copied ? "check" : "copy"} size={15} />
            </button>
          </div>
          {appointment.qr_code && (
            <div className="bk-save-bar">
              <button type="button" onClick={handleSaveQr}>
                <BookingIcon name="download" size={13} />
                Lưu mã QR phiếu hẹn
              </button>
            </div>
          )}
        </section>

        <section className="bk-card">
          <div className="bk-summary">
            <span className="bk-icon-box">
              <BookingIcon name="medical" size={22} />
            </span>
            <div>
              {specialty?.ten_chuyen_khoa && (
                <span className="bk-pill">Khám {specialty.ten_chuyen_khoa}</span>
              )}
              <div className="bk-doctor-name">{doctor?.ho_ten ? `BS. ${doctor.ho_ten}` : "—"}</div>
              <div className="bk-meta">
                <BookingIcon name="clock" size={13} />
                {formatTime(appointment.gio_kham)} • {formatDate(appointment.ngay_kham)}
              </div>
            </div>
          </div>
          <div className="bk-place">
            <BookingIcon name="mapPin" size={15} />
            <strong>{room?.ten_phong ?? "Phòng khám chưa cập nhật"}</strong>
          </div>
          <div className="bk-row">
            <span>Phí khám (tham khảo)</span>
            <strong className="bk-accent">{formatFee(appointment.phi_kham)}</strong>
          </div>
          <div className="bk-checkin">
            <BookingIcon name="shieldCheck" size={15} />
            <span>Check-in tại quầy lễ tân trước giờ hẹn 10 phút để lấy số thứ tự khám.</span>
          </div>
        </section>

        <div className="bk-actions">
          <button
            type="button"
            className="bk-btn bk-btn--primary"
            onClick={() => goTo(BOOKING_PATHS.appointments)}
          >
            <BookingIcon name="calendar" size={16} />
            Xem lịch hẹn của tôi
          </button>
          <button
            type="button"
            className="bk-btn bk-btn--outline"
            onClick={() => goTo(BOOKING_PATHS.home)}
          >
            <BookingIcon name="home" size={16} />
            Về trang chủ
          </button>
        </div>
      </main>
    </div>
  );
}

export default BookingSuccessPage;