import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createHostedBookings } from "./hosted-bookings.js";

const API_URL = "/api/bookings";
const hosted = typeof PET_CALENDAR_APPS_SCRIPT_URL === "string"
  ? createHostedBookings(PET_CALENDAR_APPS_SCRIPT_URL, normalizeBooking)
  : null;

/* ============================================================
   CONSTANTS
   ============================================================ */
const MONTH_NAMES = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
// Fixed: original list contained a duplicate ("#fa709a" twice)
const PRESET_COLORS = [
  "#667eea", "#764ba2", "#11998e", "#38ef7d",
  "#ff416c", "#ff4b2b", "#f093fb", "#f5576c",
  "#4facfe", "#43e97b", "#fa709a", "#fee140",
  "#fda085", "#a8edea",
];

/* ============================================================
   DATE UTILITIES — all in LOCAL timezone.
   Fixed: original code used new Date().toISOString() (UTC), which
   highlighted the wrong "today" and misfiled archive entries
   around midnight in any non-UTC timezone.
   ============================================================ */
const DAY_MS = 86400000;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toLocalISO(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function todayISO() {
  return toLocalISO(new Date());
}

/** "YYYY-MM-DD" -> local Date, or null for garbage input */
function parseISO(iso) {
  if (!iso || typeof iso !== "string") return null;
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Inclusive day count between two ISO dates. <= 0 means invalid range. */
function daysInclusive(startISO, endISO) {
  const a = parseISO(startISO);
  const b = parseISO(endISO);
  if (!a || !b) return 0;
  return Math.round((b - a) / DAY_MS) + 1;
}

/** "YYYY-MM-DD" -> "DD.MM.YYYY" */
function fmtDMY(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

function fmtHM(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 42 cells (6 weeks), weeks start on Monday */
function buildMonthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);
  const today = todayISO();
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const iso = toLocalISO(d);
    cells.push({ iso, day: d.getDate(), inMonth: d.getMonth() === month, isToday: iso === today });
  }
  return cells;
}

/* ============================================================
   MONEY / COLOR UTILITIES
   ============================================================ */
/** Accepts "1200", "1200,50", "1200.5" -> Number (0 on garbage) */
function parsePrice(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? "").trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

const MAX_PRICE_CENTS = 999999999;
const rubles = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", minimumFractionDigits: 0, maximumFractionDigits: 2,
});

function fmtMoney(n) {
  return rubles.format(n);
}

function parsePriceCents(value) {
  const match = /^(\d+)(?:[,.](\d{0,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= MAX_PRICE_CENTS ? cents : null;
}

function formatPriceInput(cents) {
  return cents == null ? "" : String(cents / 100).replace(".", ",");
}

/** Select the text color with the higher WCAG contrast ratio. */
function textColorFor(bg) {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg || "");
  if (!m) return "#000000";
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    .map((channel) => channel / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? "#000000" : "#ffffff";
}

/* ============================================================
   STATS — monthly earnings (prorated per day), booked days, active count
   ============================================================ */
function computeMonthStats(bookings, year, month) {
  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 0);
  const today = todayISO();

  let earnings = 0;
  let activeCount = 0;
  const bookedDays = new Set();

  for (const b of bookings) {
    if (b.endDate >= today) activeCount++;

    const start = parseISO(b.startDate);
    const end = parseISO(b.endDate);
    if (!start || !end) continue;

    const totalDays = daysInclusive(b.startDate, b.endDate);
    if (totalDays <= 0) continue; // skip invalid ranges instead of miscalculating

    const perDay = (Number(b.price) || 0) / totalDays;

    const overlapStart = start < monthStart ? monthStart : start;
    const overlapEnd = end > monthEnd ? monthEnd : end;
    if (overlapStart <= overlapEnd) {
      const overlapDays = Math.round((overlapEnd - overlapStart) / DAY_MS) + 1;
      earnings += overlapDays * perDay;
      const d = new Date(overlapStart);
      for (let i = 0; i < overlapDays; i++) {
        bookedDays.add(toLocalISO(d));
        d.setDate(d.getDate() + 1);
      }
    }
  }
  return { earnings: Math.round(earnings), bookedDays: bookedDays.size, activeCount };
}

function normalizeBooking(b) {
  return {
    id: String(b?.id ?? ""),
    petName: String(b?.petName ?? "").trim(),
    startDate: String(b?.startDate ?? "").split("T")[0],
    endDate: String(b?.endDate ?? "").split("T")[0],
    price: parsePrice(b?.price),
    color: b?.color || PRESET_COLORS[0],
    pricingMode: b?.pricingMode === "daily" && Number.isSafeInteger(b.dailyRateCents) ? "daily" : "total",
    dailyRateCents: b?.dailyRateCents,
  };
}

async function apiFetchBookings() {
  if (hosted) return hosted.list();
  const res = await fetch(API_URL, { cache: "no-store", signal: AbortSignal.timeout(16000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("Unexpected payload");
  return data.filter((b) => b && b.id != null && b.id !== "").map(normalizeBooking);
}

async function apiPost(action, data, requestId) {
  if (hosted) return hosted.write(action, data, requestId);
  let res;
  let result;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, data, requestId }),
      signal: AbortSignal.timeout(45000),
    });
    result = await res.json();
  } catch {
    throw new Error("Сервер не подтвердил операцию. Попробуйте ещё раз.");
  }
  if (!res.ok || result?.ok !== true) {
    throw new Error(result?.error || "Сервер не подтвердил операцию. Попробуйте ещё раз.");
  }
  if (action === "save" && result.booking?.id === data.id) return normalizeBooking(result.booking);
  if (action === "delete" && result.id === data.id) return result;
  throw new Error("Ответ сервера не содержит подтверждения операции. Попробуйте ещё раз.");
}

function makeId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/* ============================================================
   SMALL UI PIECES
   ============================================================ */
function Spinner({ label }) {
  return (
    <span className="spinner-wrap" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {label ? <span className="spinner-label">{label}</span> : null}
    </span>
  );
}

function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div className={`toast toast-${toast.type}`} role="status">
      {toast.type === "error" ? "⚠️ " : "✅ "}
      {toast.msg}
    </div>
  );
}

function EmptyState({ icon, children }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <p>{children}</p>
    </div>
  );
}

/* ============================================================
   BOOKING MODAL (add / edit)
   ============================================================ */
function BookingModal({ initial, editing, onClose, onWrite }) {
  const [petName, setPetName] = useState(initial.petName || "");
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState(initial.endDate);
  const [pricingMode, setPricingMode] = useState(initial.pricingMode ?? "total");
  const [quote, setQuote] = useState(() => ({
    mode: initial.pricingMode ?? "total",
    value: formatPriceInput(initial.pricingMode === "daily"
      ? initial.dailyRateCents : editing ? Math.round(initial.price * 100) : null),
  }));
  const [color, setColor] = useState(initial.color || PRESET_COLORS[0]);
  const [pending, setPending] = useState(false);
  const [writeError, setWriteError] = useState("");
  const busy = useRef(false);
  const bookingId = useRef(initial.id);
  const lastOperation = useRef(null);
  const dialogRef = useRef(null);
  const titleRef = useRef(null);
  const dismiss = useCallback(() => {
    if (!busy.current) onClose();
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    titleRef.current.focus();
    document.body.classList.add("modal-open");
    return () => {
      dialog.close();
      document.body.classList.remove("modal-open");
    };
  }, []);

  const days = daysInclusive(startDate, endDate);
  const datesValid = days > 0;
  const enteredCents = parsePriceCents(quote.value);
  const convertedCents = enteredCents == null || !datesValid ? null
    : pricingMode === "daily" ? Math.round(enteredCents / days) : enteredCents * days;
  const price = quote.mode === pricingMode || enteredCents == null || !datesValid
    ? quote.value : formatPriceInput(convertedCents);
  const valueCents = parsePriceCents(price);
  const totalCents = (valueCents ?? 0) * (pricingMode === "daily" && datesValid ? days : 1);
  const priceInvalid = (price.trim() !== "" && valueCents == null) || totalCents > MAX_PRICE_CENTS;
  const canSubmit = petName.trim().length > 0 && datesValid && !priceInvalid && !pending;

  async function submit(action, data) {
    if (busy.current) return;
    const signature = JSON.stringify({ action, data });
    if (lastOperation.current?.signature !== signature) {
      lastOperation.current = { signature, id: makeId() };
    }
    busy.current = true;
    setPending(true);
    setWriteError("");
    try {
      await onWrite(action, data, lastOperation.current.id, editing);
    } catch (error) {
      setWriteError(error.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!canSubmit) return;
    bookingId.current ||= makeId();
    submit("save", {
      id: bookingId.current,
      petName: petName.trim(),
      startDate,
      endDate,
      price: totalCents / 100,
      color,
      pricingMode,
      ...(pricingMode === "daily" && { dailyRateCents: valueCents ?? 0 }),
    });
  }

  function handleStartChange(v) {
    setStartDate(v);
    // keep range sane: if end < new start, snap end to start
    if (v && endDate && v > endDate) setEndDate(v);
  }

  return (
    <dialog
      className="modal-card"
      aria-labelledby="modalTitle"
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
      }}
    >
        <div className="modal-header">
          <h2 id="modalTitle" tabIndex={-1} ref={titleRef}>{editing ? "✏️ Редактировать бронь" : "➕ Новая бронь"}</h2>
          <button type="button" className="icon-btn" aria-label="Закрыть" onClick={dismiss} disabled={pending}>
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} aria-busy={pending}>
          <fieldset className="booking-fields" disabled={pending}>
          <div className="form-group">
            <label htmlFor="petName">Кличка питомца</label>
            <input
              id="petName"
              type="text"
              value={petName}
              onChange={(e) => setPetName(e.target.value)}
              placeholder="Например: Барсик"
              maxLength={60}
              required
            />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="startDate">Заезд</label>
              <input
                id="startDate"
                type="date"
                value={startDate}
                onChange={(e) => handleStartChange(e.target.value)}
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="endDate">Выезд</label>
              <input
                id="endDate"
                type="date"
                value={endDate}
                min={startDate}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
            </div>
          </div>

          {!datesValid && startDate && endDate ? (
            <p className="field-comment field-comment-error">⚠️ Дата выезда раньше даты заезда</p>
          ) : startDate && endDate ? (
            <p className="field-comment">📊 Всего дней: {days}</p>
          ) : null}

          <div className="form-group">
            <fieldset className="pricing-mode">
              <legend>Как задать цену</legend>
              <div className="pricing-options">
                <label><input type="radio" name="pricingMode" value="total" checked={pricingMode === "total"} onChange={() => setPricingMode("total")} />За весь период</label>
                <label><input type="radio" name="pricingMode" value="daily" checked={pricingMode === "daily"} onChange={() => setPricingMode("daily")} />За день</label>
              </div>
            </fieldset>
            <label htmlFor="price">{pricingMode === "daily" ? "Цена за день, ₽" : "Цена за весь период, ₽"}</label>
            <input
              id="price"
              type="text"
              inputMode="decimal"
              value={price}
              onChange={(e) => setQuote({ mode: pricingMode, value: e.target.value })}
              placeholder="0"
              maxLength={14}
              aria-invalid={priceInvalid || undefined}
              aria-describedby={priceInvalid || (datesValid && valueCents != null) ? "price-detail" : undefined}
            />
            {priceInvalid ? (
              <p className="field-comment field-comment-error" id="price-detail">Укажите сумму от 0 до {fmtMoney(MAX_PRICE_CENTS / 100)} с точностью до копеек.</p>
            ) : datesValid && valueCents != null ? (
              <p className="price-detail" id="price-detail" aria-live="polite">
                {pricingMode === "daily" ? "За весь период" : "За день"}
                <strong>{fmtMoney(pricingMode === "daily" ? totalCents / 100 : Math.round(totalCents / days) / 100)}</strong>
              </p>
            ) : null}
          </div>

          <div className="form-group">
            <label>Цвет метки</label>
            <div className="color-row">
              <input
                type="color"
                className="color-input"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                aria-label="Свой цвет"
              />
              <div className="color-presets">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`color-preset${c === color ? " selected" : ""}`}
                    style={{ backgroundColor: c }}
                    aria-label={`Цвет ${c}`}
                    aria-pressed={c === color}
                    onClick={() => setColor(c)}
                  />
                ))}
              </div>
            </div>
            <div className="color-preview" style={{ backgroundColor: color, color: textColorFor(color) }}>
              {petName.trim() || "Пример метки"}
            </div>
          </div>

          </fieldset>
          {writeError && <p className="write-error" role="alert">{writeError}</p>}
          <div className="modal-actions">
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {pending ? "Ждём подтверждения Google Sheets…" : editing ? "Сохранить" : "Добавить бронь"}
            </button>
            {editing ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Удалить бронь «${initial.petName}»?`)) submit("delete", { id: initial.id });
                }}
              >
                🗑 Удалить
              </button>
            ) : null}
            <button type="button" className="btn btn-ghost" onClick={dismiss} disabled={pending}>
              Отмена
            </button>
          </div>
        </form>
    </dialog>
  );
}

const dateLabel = new Intl.DateTimeFormat("ru-RU", {
  weekday: "long", day: "numeric", month: "long",
});

function describeDay(iso) {
  return dateLabel.format(parseISO(iso));
}

function BookingRows({ bookings, onSelect }) {
  return (
    <ul className="booking-list">
      {bookings.map((booking) => (
        <li key={booking.id}>
          <button type="button" className="booking-row" onClick={(event) => onSelect(booking, event)}>
            <span className="legend-dot" style={{ backgroundColor: booking.color }} aria-hidden="true" />
            <span className="booking-name">{booking.petName}</span>
            <span className="booking-dates">{fmtDMY(booking.startDate)} — {fmtDMY(booking.endDate)}</span>
            <span className="booking-price">{fmtMoney(booking.price)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function DayDialog({ dateISO, bookings, onEdit, onAdd, onClose }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    document.body.classList.add("modal-open");
    return () => {
      dialog.close();
      document.body.classList.remove("modal-open");
    };
  }, []);

  return (
    <dialog
      className="modal-card day-dialog"
      aria-labelledby="day-heading"
      ref={dialogRef}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <div className="modal-header">
        <h2 id="day-heading">{describeDay(dateISO)}</h2>
        <button type="button" className="icon-btn" aria-label="Закрыть" onClick={onClose}>✕</button>
      </div>
      <BookingRows bookings={bookings} onSelect={onEdit} />
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onAdd}>Добавить на этот день</button>
      </div>
    </dialog>
  );
}

const VISIBLE_TRACKS = 3;

function weekBookingTracks(week, bookings) {
  const first = week[0].iso;
  const last = week[6].iso;
  const weekBookings = bookings.filter((b) => b.startDate <= last && b.endDate >= first && b.startDate <= b.endDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || b.endDate.localeCompare(a.endDate) || a.id.localeCompare(b.id));
  const lastByTrack = [];
  return weekBookings.map((booking) => {
    const start = week.findIndex((cell) => cell.iso >= booking.startDate);
    const end = week.findLastIndex((cell) => cell.iso <= booking.endDate);
    const available = lastByTrack.findIndex((lastDay) => lastDay < start);
    const track = available < 0 ? lastByTrack.length : available;
    lastByTrack[track] = end;
    return { booking, start, end, track };
  });
}

function Calendar({ view, selectedDate, bookings, bookingsByDay, onSelect, onAdd, onMore, onEdit }) {
  const cells = useMemo(() => buildMonthMatrix(view.y, view.m), [view.y, view.m]);
  const weeks = useMemo(() => Array.from({ length: 6 }, (_, idx) => {
    const days = cells.slice(idx * 7, idx * 7 + 7);
    return { days, tracks: weekBookingTracks(days, bookings) };
  }), [cells, bookings]);
  const dateButtons = useRef(new Map());
  const tabDate = cells.some((cell) => cell.iso === selectedDate) ? selectedDate : cells.find((cell) => cell.inMonth).iso;

  function handleDateKey(event, index) {
    const offset = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -(index % 7), End: 6 - (index % 7),
    }[event.key];
    if (offset == null) return;
    event.preventDefault();
    const next = cells[index + offset];
    if (!next) return;
    onSelect(next.iso);
    dateButtons.current.get(next.iso)?.focus();
  }

  return (
    <section className="calendar-wrap" aria-label="Календарь на месяц">
      <div className="weekdays" aria-hidden="true">
        {WEEKDAYS.map((day) => <div className="weekday" key={day}>{day}</div>)}
      </div>
      <div className="calendar">
        {weeks.map(({ days, tracks }, weekIndex) => (
          <div
            className="calendar-week"
            key={days[0].iso}
            style={{
              "--lane-a": tracks.length ? "24px" : "0px",
              "--lane-b": tracks.some(({ track }) => track >= 1) ? "24px" : "0px",
              "--lane-c": tracks.some(({ track }) => track >= 2) ? "24px" : "0px",
            }}
          >
            {days.map((cell, dayIndex) => {
              const count = bookingsByDay.get(cell.iso)?.length ?? 0;
              const hidden = tracks.filter(({ start, end, track }) => track >= VISIBLE_TRACKS && dayIndex >= start && dayIndex <= end).length;
              return (
                <React.Fragment key={cell.iso}>
                <button
                  type="button"
                  ref={(node) => {
                    if (node) dateButtons.current.set(cell.iso, node);
                    else dateButtons.current.delete(cell.iso);
                  }}
                  className={`cell calendar-day${cell.inMonth ? "" : " cell-out"}${cell.isToday ? " cell-today" : ""}`}
                  style={{ gridColumn: dayIndex + 1 }}
                  data-date={cell.iso}
                  aria-label={`${describeDay(cell.iso)}, броней: ${count}`}
                  aria-current={cell.isToday ? "date" : undefined}
                  aria-pressed={selectedDate === cell.iso}
                  tabIndex={tabDate === cell.iso ? 0 : -1}
                  onFocus={() => onSelect(cell.iso)}
                  onClick={(event) => onAdd(cell.iso, event)}
                  onKeyDown={(event) => handleDateKey(event, weekIndex * 7 + dayIndex)}
                >
                  <span className="cell-top" aria-hidden="true">
                    <span className="cell-num">
                      {cell.day}
                      {cell.day === 1 && <span className="cell-month-short"> {MONTH_NAMES[parseISO(cell.iso).getMonth()].slice(0, 3).toLowerCase()}</span>}
                    </span>
                    {cell.isToday && <span className="today-dot" />}
                  </span>
                </button>
                {hidden > 0 && (
                  <button
                    type="button"
                    className="day-extra"
                    style={{ gridColumn: dayIndex + 1 }}
                    aria-label={`Все брони за ${describeDay(cell.iso)}`}
                    onClick={(event) => onMore(cell.iso, event)}
                  >
                    +{hidden} ещё
                  </button>
                )}
                </React.Fragment>
              );
            })}
            {tracks.filter(({ track }) => track < VISIBLE_TRACKS).map(({ booking, start, end, track }) => (
              <button
                type="button"
                key={booking.id}
                className="bar week-bar"
                style={{
                  gridColumn: `${start + 1} / ${end + 2}`, gridRow: track + 2,
                  backgroundColor: booking.color, color: textColorFor(booking.color),
                }}
                aria-label={`${booking.petName}, ${fmtDMY(booking.startDate)} — ${fmtDMY(booking.endDate)}`}
                title={`${booking.petName} · ${fmtDMY(booking.startDate)} — ${fmtDMY(booking.endDate)}`}
                onClick={(event) => onEdit(booking, event)}
              >
                {booking.petName}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Legend({ bookings, tab, setTab, query, setQuery, onEdit }) {
  const today = todayISO();
  const q = query.trim().toLowerCase();

  const { active, archive } = useMemo(() => {
    const a = [];
    const r = [];
    for (const b of bookings) (b.endDate < today ? r : a).push(b);
    a.sort((x, y) => x.startDate.localeCompare(y.startDate));
    r.sort((x, y) => y.startDate.localeCompare(x.startDate)); // archive: newest first
    return { active: a, archive: r };
  }, [bookings, today]);

  const list = (tab === "active" ? active : archive).filter(
    (b) => !q || b.petName.toLowerCase().includes(q)
  );

  return (
    <section className="legend">
      <div className="legend-head">
        <div className="tabs" role="tablist" aria-label="Статус брони" onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "active" : event.key === "End" ? "archive" : tab === "active" ? "archive" : "active";
          setTab(next);
          event.currentTarget.querySelectorAll("[role=tab]")[next === "active" ? 0 : 1].focus();
        }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "active"}
            tabIndex={tab === "active" ? 0 : -1}
            className={`tab${tab === "active" ? " active" : ""}`}
            onClick={() => setTab("active")}
          >
            📋 Активные <span className="badge">{active.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "archive"}
            tabIndex={tab === "archive" ? 0 : -1}
            className={`tab${tab === "archive" ? " active" : ""}`}
            onClick={() => setTab("archive")}
          >
            📦 Архив <span className="badge">{archive.length}</span>
          </button>
        </div>
        <input
          type="search"
          className="search-input"
          placeholder="Поиск по кличке…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Поиск по кличке"
        />
      </div>

      {list.length === 0 ? (
        <EmptyState icon={q ? "🔍" : tab === "active" ? "🏡" : "📦"}>
          {q
            ? `Ничего не найдено по запросу «${query.trim()}»`
            : tab === "active"
              ? "Активных броней пока нет — самое время добавить!"
              : "Архив пуст"}
        </EmptyState>
      ) : (
        <ul className="legend-list">
          {list.map((b) => {
            const days = daysInclusive(b.startDate, b.endDate);
            return (
              <li key={b.id}>
                <button type="button" className="legend-item" onClick={(event) => onEdit(b, event)}>
                  <span className="legend-dot" style={{ backgroundColor: b.color }} />
                  <span className="legend-main">
                    <span className="legend-name">{b.petName}</span>
                    <span className="legend-dates">
                      {fmtDMY(b.startDate)} — {fmtDMY(b.endDate)}
                      {days > 0 ? ` · ${days} дн.` : ""}
                    </span>
                  </span>
                  <span className="legend-price">{fmtMoney(b.price)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ============================================================
   APP
   ============================================================ */
function App() {
  const [bookings, setBookings] = useState([]);
  const [phase, setPhase] = useState("loading"); // loading | ready | error
  const [syncing, setSyncing] = useState(false);
  const [writing, setWriting] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [view, setView] = useState(() => {
    const t = new Date();
    return { y: t.getFullYear(), m: t.getMonth() };
  });
  const [tab, setTab] = useState("active");
  const [query, setQuery] = useState("");
  const [selectedDate, setSelectedDate] = useState(todayISO);
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);
  const addButtonRef = useRef(null);
  const modalTrigger = useRef(null);

  const toastTimer = useRef(null);
  // Fixed: request sequencing guard — prevents stale responses from
  // overwriting fresher state when multiple fetches race
  const fetchSeq = useRef(0);

  const closeModal = useCallback(() => {
    setModal(null);
    requestAnimationFrame(() => {
      const target = modalTrigger.current?.isConnected ? modalTrigger.current : addButtonRef.current;
      target?.focus({ preventScroll: true });
    });
  }, []);

  function openBooking(next, event) {
    modalTrigger.current = event.currentTarget;
    setModal(next);
  }

  function openEdit(booking, event) {
    openBooking({ type: "edit", booking }, event);
  }

  function showToday() {
    const now = new Date();
    setView({ y: now.getFullYear(), m: now.getMonth() });
    setSelectedDate(toLocalISO(now));
  }

  function changeMonth(offset) {
    const first = new Date(view.y, view.m + offset, 1);
    const now = new Date();
    setView({ y: first.getFullYear(), m: first.getMonth() });
    setSelectedDate(toLocalISO(now.getFullYear() === first.getFullYear() && now.getMonth() === first.getMonth() ? now : first));
  }

  const showToast = useCallback((msg, type = "success") => {
    setToast({ msg, type, key: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }, []);

  const load = useCallback(
    async ({ initial = false, silent = false } = {}) => {
      const seq = ++fetchSeq.current;
      setSyncing(true);
      try {
        const data = await apiFetchBookings();
        if (seq !== fetchSeq.current) return true; // a newer fetch is in flight
        setBookings(data);
        setPhase("ready");
        setLastUpdated(new Date());
        return true;
      } catch (err) {
        console.error("Ошибка загрузки данных:", err);
        if (seq === fetchSeq.current && initial) setPhase("error");
        if (seq === fetchSeq.current && !silent) showToast("Не удалось обновить календарь. Попробуйте ещё раз.", "error");
        return false;
      } finally {
        if (seq === fetchSeq.current) setSyncing(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    load({ initial: true });
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [load]);

  const handleWrite = useCallback(
    async (action, data, requestId, editing) => {
      ++fetchSeq.current;
      setSyncing(false);
      setWriting(true);
      try {
        const result = await apiPost(action, data, requestId);
        if (action === "delete") {
          setBookings((prev) => prev.filter((booking) => booking.id !== result.id));
          showToast("Бронь удалена");
        } else {
          setBookings((prev) => prev.some((booking) => booking.id === result.id)
            ? prev.map((booking) => booking.id === result.id ? result : booking)
            : [...prev, result]);
          showToast(editing ? "Бронь обновлена" : "Бронь добавлена");
        }
        closeModal();
      } finally {
        setWriting(false);
      }
    },
    [closeModal, showToast]
  );

  /* ---- derived data ---- */
  const bookingsByDay = useMemo(() => {
    return new Map(buildMonthMatrix(view.y, view.m).map(({ iso }) => [
      iso, bookings.filter((b) => b.startDate <= iso && b.endDate >= iso),
    ]));
  }, [bookings, view.y, view.m]);

  const stats = useMemo(
    () => computeMonthStats(bookings, view.y, view.m),
    [bookings, view.y, view.m]
  );

  const now = new Date();
  const isCurrentMonth = view.y === now.getFullYear() && view.m === now.getMonth();

  /* ---- render ---- */
  if (phase === "loading") {
    return (
      <div className="fullscreen-state">
        <Spinner label="Подождите, данные загружаются…" />
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="fullscreen-state">
        <EmptyState icon="😿">
          Не удалось загрузить брони из Google Sheets.
          <br />
          Проверьте подключение и повторите.
        </EmptyState>
        <button type="button" className="btn btn-primary" onClick={() => { setPhase("loading"); load({ initial: true }); }}>
          🔄 Повторить
        </button>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="title">🐾 Календарь передержки животных</h1>

        <div className="topbar-row">
          <div className="month-nav">
            <button
              type="button"
              className="icon-btn"
              aria-label="Предыдущий месяц"
              onClick={() => changeMonth(-1)}
            >
              ‹
            </button>
            <div className="month-label" aria-live="polite">
              {MONTH_NAMES[view.m]} {view.y}
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Следующий месяц"
              onClick={() => changeMonth(1)}
            >
              ›
            </button>
            {!isCurrentMonth ? (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={showToday}
              >
                Сегодня
              </button>
            ) : null}
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="Обновить данные"
              title="Обновить данные"
              onClick={() => load({ silent: false })}
              disabled={syncing || writing}
            >
              {syncing ? <span className="spinner spinner-mini" aria-hidden="true" /> : "↻"}
            </button>
            {lastUpdated ? (
              <span className="sync-note" title="Время последнего обновления">
                Обновлено {fmtHM(lastUpdated)}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-success"
              ref={addButtonRef}
              onClick={(event) => openBooking({ type: "add", dateISO: todayISO() }, event)}
            >
              + Добавить бронь
            </button>
          </div>
        </div>

        <div className="stats">
          <div className="stat stat-earnings">
            <span className="stat-label">💰 Выручка за {MONTH_NAMES[view.m].toLowerCase()}</span>
            <span className="stat-value">{fmtMoney(stats.earnings)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">📅 Занято дней</span>
            <span className="stat-value">{stats.bookedDays}</span>
          </div>
          <div className="stat">
            <span className="stat-label">🐶 Активных броней</span>
            <span className="stat-value">{stats.activeCount}</span>
          </div>
        </div>
      </header>

      <main>
        <Calendar
          view={view}
          selectedDate={selectedDate}
          bookings={bookings}
          bookingsByDay={bookingsByDay}
          onSelect={setSelectedDate}
          onAdd={(dateISO, event) => openBooking({ type: "add", dateISO }, event)}
          onMore={(dateISO, event) => openBooking({ type: "day", dateISO }, event)}
          onEdit={openEdit}
        />

        <Legend bookings={bookings} tab={tab} setTab={setTab} query={query} setQuery={setQuery} onEdit={openEdit} />
      </main>

      {modal && modal.type !== "day" ? (
        <BookingModal
          initial={
            modal.type === "edit"
              ? modal.booking
              : {
                  id: "",
                  petName: "",
                  startDate: modal.dateISO,
                  endDate: modal.dateISO,
                  price: 0,
                  color: PRESET_COLORS[0],
                }
          }
          editing={modal.type === "edit"}
          onClose={closeModal}
          onWrite={handleWrite}
        />
      ) : null}
      {modal?.type === "day" && (
        <DayDialog
          dateISO={modal.dateISO}
          bookings={bookingsByDay.get(modal.dateISO) ?? []}
          onEdit={(booking) => setModal({ type: "edit", booking })}
          onAdd={() => setModal({ type: "add", dateISO: modal.dateISO })}
          onClose={closeModal}
        />
      )}

      <Toast toast={toast} />
    </div>
  );
}

/* ============================================================
   MOUNT (guarded so the file can also be imported in tests)
   ============================================================ */
if (typeof document !== "undefined") {
  const rootEl = document.getElementById("root");
  if (rootEl) createRoot(rootEl).render(<App />);
}

export {
  App,
  buildMonthMatrix,
  daysInclusive,
  toLocalISO,
  textColorFor,
  parseISO,
  parsePrice,
  computeMonthStats,
};
