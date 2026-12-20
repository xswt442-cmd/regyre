import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bookPath,
  clearAllLastLocations,
  clearLastLocation,
  comparePath,
  graphPath,
  readLastLocation,
  saveLastLocation,
} from "./routing";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("routing helpers", () => {
  it("builds canonical reader, graph, and compare paths", () => {
    expect(bookPath("b1", "br1", "ev1")).toBe("/books/b1?branch=br1&event=ev1");
    expect(graphPath("b1", "br1", "ev1")).toBe("/books/b1/graph?branch=br1&event=ev1");
    expect(comparePath("b1", "a1", "l1", "r1")).toBe(
      "/books/b1/compare?anchor=a1&left=l1&right=r1",
    );
    expect(bookPath("b1", null, null)).toBe("/books/b1");
  });

  it("saves, reads, clears, and recovers from corrupt last location storage", () => {
    saveLastLocation("b1", "br1", "ev1");
    expect(readLastLocation("b1")).toEqual({
      branch: "br1",
      event: "ev1",
    });

    clearLastLocation("b1");
    expect(readLastLocation("b1")).toBeNull();

    saveLastLocation("b1", "br1", null);
    saveLastLocation("b2", "br2", "ev2");
    clearAllLastLocations();
    expect(readLastLocation("b1")).toBeNull();
    expect(readLastLocation("b2")).toBeNull();

    window.localStorage.setItem("regyre:last-location:b3", "{bad-json");
    expect(readLastLocation("b3")).toBeNull();
  });

  it("tolerates localStorage exceptions without throwing", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(() => saveLastLocation("b1", "br1", "ev1")).not.toThrow();
    expect(readLastLocation("b1")).toBeNull();
    expect(() => clearLastLocation("b1")).not.toThrow();
  });
});
