import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  exportBook,
  fetchBooks,
  safeHttpUrl,
  setUnauthorizedHandler,
} from "./books";

afterEach(() => {
  setUnauthorizedHandler(null);
  vi.unstubAllGlobals();
});

describe("books runtime checks and error mapping", () => {
  it("validates safeHttpUrl strictly", () => {
    expect(safeHttpUrl("https://example.test/a")).toBe("https://example.test/a");
    expect(safeHttpUrl("http://example.test/b")).toBe("http://example.test/b");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("not a url")).toBeNull();
  });

  it("rejects malformed book payloads with invalid visibility", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            books: [
              {
                id: "b1",
                title: "T",
                description: "",
                visibility: "unlisted",
                updatedAt: "2026-12-20T00:00:00Z",
                revision: 1,
                changeVersion: 1,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    await expect(fetchBooks()).rejects.toThrow(/数据格式不正确/);
  });

  it("maps 401/413/429 errors, hides raw HTML, and invokes unauthorized handler", async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response("<html><body>401 Unauthorized</body></html>", {
          status: 401,
          headers: { "Content-Type": "text/html" },
        }),
      ),
    );
    try {
      await fetchBooks();
      expect.unreachable("should throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("unauthorized");
      expect((error as ApiError).message).not.toContain("<html>");
    }
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response("<html>too large</html>", { status: 413 }),
      ),
    );
    await expect(fetchBooks()).rejects.toMatchObject({
      code: "payload_too_large",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "slow down" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    await expect(fetchBooks()).rejects.toMatchObject({
      code: "rate_limited",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response("<html>unauthorized export</html>", { status: 401 }),
      ),
    );
    await expect(exportBook("book-1", "json")).rejects.toMatchObject({
      code: "unauthorized",
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });
});
