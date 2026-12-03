import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { doctorQueueApi } from "../../../api/doctorQueue";
import ConfirmModal from "../../../components/ui/ConfirmModal";
import { useToast } from "../../../components/ui/useToast";
import "./callPatient.css";

const STATUS_LABELS = {
  CHO_KHAM: "Chờ khám",
  DANG_GOI: "Đang gọi",
  DANG_KHAM: "Đang khám",
  BO_LUOT: "Bỏ lượt",
  VANG_MAT: "Vắng mặt",
  DA_XONG: "Đã xong",
};

const LANE_LABELS = { ONLINE: "A · Online", OFFLINE: "B · Offline" };

// "08:45:00" -> "08:45"; Offline không có giờ hẹn -> "—"
const formatTime = (value) =>
  typeof value === "string" && value.length >= 5 ? value.slice(0, 5) : "—";

// Chỉ hiện dữ liệu backend trả về: có tên phòng thì hiện tên, chỉ có id thì "Phòng #id"
const roomText = (room) => {
  if (room?.ten_phong) return room.ten_phong;
  if (room?.id != null) return `Phòng #${room.id}`;
  return "";
};

const statusText = (value) =>
  STATUS_LABELS[value] || (typeof value === "string" && value) || "—";

function CallPatientPage() {
  // current = { queue, patient, appointment, room } của bệnh nhân DANG_GOI
  const [current, setCurrent] = useState(null);
  const [room, setRoom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const toast = useToast();
  const [pending, setPending] = useState(null); // "next" | "skip" | "start"
  const [notice, setNotice] = useState(null); // { type, title, text } — mỗi lúc 1 thông báo
  const [skipModalOpen, setSkipModalOpen] = useState(false);
  const [skipError, setSkipError] = useState("");
  const busyRef = useRef(false); // chặn double-click trước khi state kịp render
  const navigate = useNavigate();

  const applyCurrent = (data) => {
    setCurrent(data?.has_calling && data.queue ? data : null);
    if (data?.room) setRoom(data.room);
  };

  // Vào trang / F5: đọc bệnh nhân đang gọi bằng API read-only, KHÔNG gọi POST /next
  useEffect(() => {
    let cancelled = false;
    doctorQueueApi
      .getCurrent()
      .then((res) => {
        if (!cancelled) applyCurrent(res?.data);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const retryLoad = () => {
    setLoadError(null);
    setLoading(true);
    setReloadKey((value) => value + 1);
  };

  const runAction = async (name, action) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPending(name);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setNotice({
        type: "error",
        title: "Không thực hiện được",
        text: err?.message || "Đã có lỗi xảy ra, vui lòng thử lại.",
      });
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  };

  const handleNext = () =>
    runAction("next", async () => {
      try {
        const res = await doctorQueueApi.callNext();
        const data = res?.data;
        if (data?.called && data.queue) {
          setCurrent(data);
          if (data.room) setRoom(data.room);
          return;
        }
        setCurrent(null);
        if (data?.room_id != null) {
          setRoom((prev) => (prev?.id === data.room_id ? prev : { id: data.room_id }));
        }
        setNotice({
          type: "info",
          title: "Hàng đợi trống",
          text: data?.message || "Hiện không có bệnh nhân chờ khám.",
        });
      } catch (err) {
        if (err?.status !== 409 || err?.code !== "ALREADY_CALLING") throw err;
        // Đang có bệnh nhân DANG_GOI (vd: mở ở tab khác) -> đồng bộ lại bằng API read-only
        const res = await doctorQueueApi.getCurrent();
        applyCurrent(res?.data);
        setNotice({
          type: "warning",
          title: "Đang có bệnh nhân được gọi",
          text: err.message,
        });
      }
    });

  const openSkipModal = () => {
    if (busyRef.current || !current?.queue?.id) return;
    setSkipError("");
    setSkipModalOpen(true);
  };

  const cancelSkipModal = () => {
    if (busyRef.current) return;
    setSkipModalOpen(false);
    setSkipError("");
  };

  const handleConfirmSkip = async () => {
    const q = current?.queue;
    if (busyRef.current || !q?.id) return;
    busyRef.current = true;
    setPending("skip");
    setSkipError("");
    setNotice(null);
    try {
      const res = await doctorQueueApi.skip(q.id);
      const statusLabel = statusText(res?.data?.trang_thai);
      const title = `${q.nhan_stt || "Bệnh nhân"}: ${statusLabel}`;
      setSkipModalOpen(false);
      setCurrent(null);
      setNotice({
        type: "info",
        title,
        text: res?.message || "",
      });
      toast.info(res?.message || "Đã ghi nhận bệnh nhân vắng mặt.", { title });
    } catch (err) {
      setSkipError(err?.message || "Không thực hiện được, vui lòng thử lại.");
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  };

  const handleStart = () => {
    const queue = current?.queue;
    const name = current?.patient?.ho_ten;
    if (!queue?.id) return;
    runAction("start", async () => {
      const res = await doctorQueueApi.start(queue.id);
      // C4-03: chuyển sang màn khám bằng ho_so_id Backend trả về
      const hoSoId = res?.data?.ho_so_id;
      if (hoSoId != null) {
        navigate(`/doctor/examination/${encodeURIComponent(hoSoId)}`);
        return;
      }
      setCurrent(null);
      setNotice({
        type: "success",
        title: "Đã bắt đầu khám",
        text: [queue.nhan_stt, name].filter(Boolean).join(" – "),
      });
    });
  };

  const busy = pending !== null;
  const queue = current?.queue;
  const roomLabel = roomText(current?.room || room);

  return (
    <div className="cp-page">
      <div className="cp-toolbar">
        <div className="cp-toolbar__meta">
          <span className="cp-room-badge">Phòng khám</span>
          <p className="cp-room">{roomLabel || "Chưa xác định phòng khám"}</p>
        </div>
        <button
          type="button"
          className="cp-btn cp-btn--primary cp-btn--call-next"
          onClick={handleNext}
          disabled={busy || loading || Boolean(loadError)}
        >
          {pending === "next" ? "Đang gọi..." : "Bệnh nhân tiếp theo"}
        </button>
      </div>

      {notice && (
        <div
          className={`cp-notice cp-notice--${notice.type}`}
          role={notice.type === "error" ? "alert" : "status"}
        >
          <strong>{notice.title}</strong>
          {notice.text && <p>{notice.text}</p>}
        </div>
      )}

      {loading && (
        <div className="cp-state" role="status">
          <span className="cp-spinner" aria-hidden="true" />
          Đang tải bệnh nhân đang gọi...
        </div>
      )}

      {!loading && loadError && (
        <div className="cp-state cp-state--error" role="alert">
          <p>{loadError.message || "Không tải được bệnh nhân đang gọi."}</p>
          <button type="button" className="cp-btn cp-btn--primary" onClick={retryLoad}>
            Thử lại
          </button>
        </div>
      )}

      {!loading && queue && (
        <section className="cp-card">
          <div className="cp-card__head">
            <div className="cp-card__title-group">
              <span className="cp-card__eyebrow">Đang điều phối</span>
              <h2 className="cp-card__title">Bệnh nhân đang gọi</h2>
            </div>
            <span className="cp-pill cp-pill--calling">{statusText(queue.trang_thai)}</span>
          </div>

          <div className="cp-card__body">
            <div className="cp-stt">
              <span className="cp-stt__label">Số thứ tự</span>
              <strong className="cp-stt__num">{queue.nhan_stt || "—"}</strong>
              <span
                className={`cp-stt__badge cp-pill cp-pill--${queue.loai === "OFFLINE" ? "offline" : "online"}`}
              >
                {LANE_LABELS[queue.loai] || queue.loai || "—"}
              </span>
            </div>

            <div className="cp-info">
              <div className="cp-info__header">
                <span className="cp-info__label">Họ và tên bệnh nhân</span>
                <h3 className="cp-info__name">{current.patient?.ho_ten || "—"}</h3>
              </div>

              <dl className="cp-info__grid">
                <div className="cp-info__item">
                  <dt>Hàng đợi tiếp nhận</dt>
                  <dd>
                    <span
                      className={`cp-pill cp-pill--${queue.loai === "OFFLINE" ? "offline" : "online"}`}
                    >
                      {LANE_LABELS[queue.loai] || queue.loai || "—"}
                    </span>
                  </dd>
                </div>
                <div className="cp-info__item">
                  <dt>Giờ hẹn khám</dt>
                  <dd>{formatTime(current.appointment?.gio_kham)}</dd>
                </div>
                <div className="cp-info__item">
                  <dt>Số lần đã gọi</dt>
                  <dd>{queue.so_lan_goi ?? "—"}</dd>
                </div>
              </dl>
            </div>
          </div>

          <div className="cp-card__actions">
            <button
              type="button"
              className="cp-btn cp-btn--primary cp-btn--start"
              onClick={handleStart}
              disabled={busy}
            >
              {pending === "start" ? "Đang xử lý..." : "Bắt đầu khám"}
            </button>
            <div className="cp-card__actions-right">
              <button
                type="button"
                className="cp-btn cp-btn--danger"
                onClick={openSkipModal}
                disabled={busy}
              >
                {pending === "skip" ? "Đang xử lý..." : "Vắng mặt"}
              </button>
            </div>
          </div>
        </section>
      )}

      {!loading && !loadError && !queue && !notice && (
        <div className="cp-card cp-card--empty">
          <div className="cp-empty">
            <span className="cp-empty__badge">Sẵn sàng tiếp nhận</span>
            <h3 className="cp-empty__title">Chưa có bệnh nhân đang gọi</h3>
            <p className="cp-empty__text">
              Phòng khám đang ở trạng thái sẵn sàng tiếp nhận. Bấm nút <strong>“Bệnh nhân tiếp theo”</strong> để gọi số khám kế tiếp vào phòng.
            </p>
            <button
              type="button"
              className="cp-btn cp-btn--primary cp-btn--call-next"
              onClick={handleNext}
              disabled={busy}
            >
              {pending === "next" ? "Đang gọi..." : "Bệnh nhân tiếp theo"}
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={skipModalOpen && Boolean(queue)}
        variant="danger"
        title="Xác nhận bệnh nhân vắng mặt"
        description={
          <>
            Xác nhận bệnh nhân <strong>{current?.patient?.ho_ten || "—"}</strong> (STT{" "}
            <strong>{queue?.nhan_stt || "—"}</strong>) vắng mặt?
          </>
        }
        warning="Lượt khám sẽ chuyển trạng thái theo quy định hàng đợi để bác sĩ tiếp tục gọi bệnh nhân kế tiếp."
        error={skipError}
        confirmLabel={pending === "skip" ? "Đang xử lý..." : "Xác nhận vắng mặt"}
        cancelLabel="Hủy bỏ"
        loading={pending === "skip"}
        onConfirm={handleConfirmSkip}
        onCancel={cancelSkipModal}
      />
    </div>
  );
}

export default CallPatientPage;