// GitHub Pages serves static files. This adapter uses the existing Apps Script
// endpoint and verifies its writes through a readable follow-up request.
export function createHostedBookings(url, normalize, {
  fetchImpl = fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  getStorage = () => localStorage,
} = {}) {
  const operations = new Set();
  const storageKey = "pet-calendar:pricing";

  function readPricing() {
    try {
      const value = JSON.parse(getStorage().getItem(storageKey));
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  function matchesPrice(a, b) {
    return Math.round(a.price * 100) === Math.round(b.price * 100);
  }

  function matchesDates(a, b) {
    return a.startDate === b.startDate && a.endDate === b.endDate;
  }

  async function list() {
    const response = await fetchImpl(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) throw new Error("Не удалось получить брони из Google Sheets.");
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error("Не удалось прочитать список броней.");
    const stored = readPricing();
    return rows.filter((row) => row?.id != null && row.id !== "").map((row) => {
      const booking = normalize(row);
      const pricing = Object.hasOwn(stored, booking.id) ? stored[booking.id] : null;
      if (pricing && matchesDates(booking, pricing) && matchesPrice(booking, pricing)) {
        return { ...booking, pricingMode: "daily", dailyRateCents: pricing.dailyRateCents };
      }
      return booking;
    });
  }

  function rememberPricing(action, booking) {
    const stored = readPricing();
    if (action === "save" && booking.pricingMode === "daily") {
      const { id, startDate, endDate, price, dailyRateCents } = booking;
      Object.defineProperty(stored, id, { value: { startDate, endDate, price, dailyRateCents }, enumerable: true, configurable: true });
    } else {
      delete stored[booking.id];
    }
    try {
      getStorage().setItem(storageKey, JSON.stringify(stored));
    } catch {
      // Private browsing may disable storage. The booking itself is in Sheets.
    }
  }

  async function write(action, booking, requestId) {
    function confirmed(rows) {
      const sameId = rows.filter((row) => row.id === booking.id);
      if (action === "delete") return sameId.length === 0;
      if (sameId.length !== 1) return false;
      const row = sameId[0];
      return row.petName === booking.petName && matchesDates(row, booking) && matchesPrice(row, booking) &&
        String(row.color).toLowerCase() === String(booking.color).toLowerCase();
    }

    function finish() {
      rememberPricing(action, booking);
      operations.delete(requestId);
      return booking;
    }

    if (!operations.has(requestId)) {
      if (confirmed(await list())) return finish();
      const { id, petName, startDate, endDate, price, color } = booking;
      const data = action === "delete" ? { id } : { id, petName, startDate, endDate, price, color };
      operations.add(requestId);
      try {
        await fetchImpl(url, {
          method: "POST",
          mode: "no-cors",
          body: JSON.stringify({ action, data }),
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        // A dropped response can follow a successful write. Check before retrying.
      }
    }

    for (const delay of [0, 800, 1700]) {
      if (delay) await wait(delay);
      const rows = await list().catch(() => null);
      if (rows && confirmed(rows)) return finish();
    }
    throw new Error("Google Sheets пока не подтвердила изменение. Повторите, чтобы проверить ту же операцию.");
  }

  return { list, write };
}
