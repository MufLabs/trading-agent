import { describe, expect, it } from "vitest";
import { formatStamp, formatTime } from "./format";

describe("formatStamp", () => {
  it("keeps the date, because the feed spans several days", () => {
    // Regression: the console showed only HH:MM:SS. Eight rows spread over
    // three days then read 02:48, 18:55, 02:55, 22:55 — a correctly sorted feed
    // that looks shuffled, because the date that explains the order is hidden.
    expect(formatStamp("2026-12-01T21:48:33.000Z")).toBe("01 Dec 21:48");
  });

  it("renders the same text on server and client", () => {
    // Sliced from the ISO string instead of localised through Date, so a
    // machine in UTC-5 and one in UTC+2 cannot produce different text and
    // trigger a hydration mismatch.
    const iso = "2026-08-03T04:05:06.000Z";
    expect(formatStamp(iso)).toBe(formatStamp(iso));
    expect(formatStamp(iso)).toBe("03 Aug 04:05");
  });

  it("handles every month abbreviation", () => {
    const months = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    months.forEach((label, index) => {
      const month = String(index + 1).padStart(2, "0");
      expect(formatStamp(`2026-${month}-15T12:00:00.000Z`)).toBe(`15 ${label} 12:00`);
    });
  });

  it("degrades instead of printing NaN", () => {
    expect(formatStamp(null)).toBe("—");
    expect(formatStamp(undefined)).toBe("—");
    expect(formatStamp("")).toBe("—");
    expect(formatStamp("not-a-date")).toBe("—");
  });
});

describe("formatTime", () => {
  it("still returns the bare UTC time where only the time is wanted", () => {
    expect(formatTime("2026-12-01T21:48:33.000Z")).toBe("21:48:33");
    expect(formatTime(null)).toBe("—");
  });
});
