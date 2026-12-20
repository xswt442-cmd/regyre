import { afterEach, describe, expect, it, vi } from "vitest";
import { generateUuid } from "./uuid";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("generateUuid", () => {
  it("uses crypto.randomUUID when available", () => {
    expect(generateUuid()).toMatch(UUID_V4);
  });

  it("falls back to crypto.getRandomValues when randomUUID is absent", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => {
        for (let i = 0; i < bytes.length; i += 1) {
          bytes[i] = (i * 17 + 5) & 0xff;
        }
        return bytes;
      },
    });
    expect(generateUuid()).toMatch(UUID_V4);
  });

  it("falls back to Math.random when crypto is undefined", () => {
    vi.stubGlobal("crypto", undefined);
    expect(generateUuid()).toMatch(UUID_V4);
  });
});
