import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  exportBook,
  fetchBooks,
  getRequestErrorMessage,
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

  it("maps all getRequestErrorMessage branches cleanly", () => {
    expect(
      getRequestErrorMessage(
        new ApiError("stale", 409, "conflict", null, 7),
      ),
    ).toContain("当前版本 7");
    expect(
      getRequestErrorMessage(
        new ApiError("head moved", 409, "conflict", "head-1", null),
      ),
    ).toContain("分支末尾已经变化");
    expect(
      getRequestErrorMessage(new ApiError("dup op", 409, "conflict", null, null)),
    ).toContain("操作编号与已有内容冲突");
    expect(
      getRequestErrorMessage(new ApiError("missing", 404, "not_found", null, null)),
    ).toContain("不存在");
    expect(
      getRequestErrorMessage(new ApiError("bad title", 400, "invalid", null, null)),
    ).toContain("bad title");
    expect(
      getRequestErrorMessage(
        new ApiError("outside", 400, "outside_history", null, null),
      ),
    ).toContain("因果来源不在当前分支或本批事件中");
    expect(
      getRequestErrorMessage(new ApiError("expired", 401, "unauthorized", null, null)),
    ).toContain("维护者会话已失效");
    expect(
      getRequestErrorMessage(
        new ApiError("too big", 413, "payload_too_large", null, null),
      ),
    ).toContain("体积超出服务端限制");
    expect(
      getRequestErrorMessage(new ApiError("slow", 429, "rate_limited", null, null)),
    ).toContain("请求过于频繁");
    expect(
      getRequestErrorMessage(new ApiError("down", 503, "unavailable", null, null)),
    ).toContain("服务暂时不可用");
    expect(
      getRequestErrorMessage(new ApiError("bad origin", 403, "forbidden", null, null)),
    ).toContain("请求来源未被服务接受");
    expect(
      getRequestErrorMessage(new ApiError("bad gateway", 502, "upstream", null, null)),
    ).toContain("bad gateway");
    expect(
      getRequestErrorMessage(new ApiError("", 500, "unknown", null, null)),
    ).toContain("HTTP 500");
    expect(getRequestErrorMessage(new TypeError("Failed to fetch"))).toContain(
      "无法连接服务",
    );
    expect(getRequestErrorMessage(new Error("boom"))).toBe("boom");
    expect(getRequestErrorMessage("unexpected")).toBe("操作失败，请重试。");
  });
});
