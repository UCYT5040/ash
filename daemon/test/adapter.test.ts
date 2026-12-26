import { describe, expect, test } from "bun:test";
import {
  AriAdapter,
  AriAuthError,
  AriError,
  AriHttpError,
  parseProjectTarget,
} from "../src/ari/adapter";

function mockFetch(handler: (input: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

describe("ari/adapter", () => {
  test("parseProjectTarget handles URL, path, slash shorthand, and bare id", () => {
    expect(
      parseProjectTarget(
        "https://ari.hackclub.com/p/som/review/abc123",
        undefined,
        "https://ari.hackclub.com",
      ),
    ).toEqual({ program: "som", id: "abc123" });

    expect(parseProjectTarget("/p/som/review/abc123")).toEqual({
      program: "som",
      id: "abc123",
    });

    expect(parseProjectTarget("som/abc123")).toEqual({
      program: "som",
      id: "abc123",
    });

    expect(parseProjectTarget("abc123", "som")).toEqual({
      program: "som",
      id: "abc123",
    });

    expect(() => parseProjectTarget("abc123")).toThrow(AriError);
  });

  test("sends Cookie header and decodes queue with query params", async () => {
    let seenUrl = "";
    let seenCookie = "";

    const adapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "session=secret",
      fetch: mockFetch((url, init) => {
        seenUrl = url;
        seenCookie = new Headers(init?.headers).get("cookie") ?? "";
        const body = {
          type: "data",
          nodes: [
            {
              type: "data",
              data: [
                {
                  rows: 1,
                  total: 2,
                  page: 3,
                  track: 4,
                  sort: 5,
                  startId: 6,
                  bothTracks: 7,
                },
                [],
                0,
                1,
                "software",
                "hours",
                null,
                true,
              ],
            },
          ],
        };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    });

    const queue = await adapter.getQueue("som", { page: 2, sort: "hours", track: "software" });
    expect(seenUrl).toBe(
      "https://ari.hackclub.com/p/som/queue/__data.json?page=2&sort=hours&track=software",
    );
    expect(seenCookie).toBe("session=secret");
    expect(queue.page).toBe(1);
    expect(queue.sort).toBe("hours");
    expect(queue.track).toBe("software");
  });

  test("maps login redirect and HTML responses to AriAuthError", async () => {
    const redirectAdapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "session=expired",
      fetch: mockFetch(
        () => new Response(null, { status: 302, headers: { location: "/login" } }),
      ),
    });
    await expect(redirectAdapter.verifySession()).rejects.toBeInstanceOf(AriAuthError);

    const htmlAdapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "session=expired",
      fetch: mockFetch(
        () =>
          new Response("<html>Login</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      ),
    });
    await expect(htmlAdapter.verifySession()).rejects.toBeInstanceOf(AriAuthError);
  });

  test("maps devalue redirect envelope to login into AriAuthError", async () => {
    const adapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "session=expired",
      fetch: mockFetch(
        () =>
          new Response(
            JSON.stringify({ type: "redirect", status: 302, location: "/auth/start" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    await expect(adapter.verifySession()).rejects.toBeInstanceOf(AriAuthError);
  });

  test("verifySession rejects HTTP 200 payload with user: null", async () => {
    const adapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "ari_session=invalid",
      fetch: mockFetch(
        () =>
          new Response(
            JSON.stringify({
              type: "data",
              nodes: [
                {
                  type: "data",
                  data: [{ user: 1, privateOverlay: 1 }, null],
                },
                null,
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    await expect(adapter.verifySession()).rejects.toBeInstanceOf(AriAuthError);
  });

  test("getQueue surfaces SvelteKit node-level error as AriHttpError", async () => {
    const adapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "ari_session=valid",
      fetch: mockFetch(
        () =>
          new Response(
            JSON.stringify({
              type: "data",
              nodes: [
                { type: "data", data: [{ user: 1 }, { id: 2 }, "u1"] },
                { type: "error", error: { message: "Program not found" }, status: 404 },
                { type: "skip" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    });
    await expect(adapter.getQueue("bad-program")).rejects.toThrow("Program not found");
  });

  test("maps HTTP 500 to AriHttpError", async () => {
    const adapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "session=ok",
      fetch: mockFetch(() => new Response("boom", { status: 500 })),
    });
    await expect(adapter.fetchRawData("/")).rejects.toBeInstanceOf(AriHttpError);
  });

  test("saveDraft posts draft payload with Cookie and Origin and handles 409/401", async () => {
    let capturedUrl = "";
    let capturedMethod = "";
    let capturedOrigin = "";
    let capturedCookie = "";
    let capturedContentType = "";
    let capturedBody: unknown = null;

    const draft = {
      note: "Great work!",
      audit: "Tested locally on Linux, all hours approved.",
      technicalFeatures: "TypeScript CLI with SQLite.",
      deflationReason: "",
      adjustments: {},
      deflateSeconds: null,
      collaboratorDeflates: {},
      collaboratorNotes: {},
      fieldValues: {},
      checks: [true, false],
      fixChecks: [],
    };

    const okAdapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "ari_session=valid",
      fetch: mockFetch(async (url, init) => {
        capturedUrl = url;
        capturedMethod = init?.method ?? "";
        const headers = new Headers(init?.headers);
        capturedOrigin = headers.get("origin") ?? "";
        capturedCookie = headers.get("cookie") ?? "";
        capturedContentType = headers.get("content-type") ?? "";
        capturedBody = JSON.parse(String(init?.body ?? "null"));
        return Response.json({ ok: true });
      }),
    });

    expect(await okAdapter.saveDraft("prog1", "sub1", draft)).toEqual({ ok: true });
    expect(capturedUrl).toBe("https://ari.hackclub.com/p/prog1/review/sub1/draft");
    expect(capturedMethod).toBe("POST");
    expect(capturedOrigin).toBe("https://ari.hackclub.com");
    expect(capturedCookie).toBe("ari_session=valid");
    expect(capturedContentType).toBe("application/json");
    expect(capturedBody).toEqual(draft);

    const lockedAdapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "ari_session=valid",
      fetch: mockFetch(() => Response.json({ error: "locked" }, { status: 409 })),
    });
    let lockedErr: unknown = null;
    try {
      await lockedAdapter.saveDraft("prog1", "sub1", draft);
    } catch (err) {
      lockedErr = err;
    }
    expect(lockedErr).toBeInstanceOf(AriHttpError);
    expect((lockedErr as AriHttpError).status).toBe(409);
    expect((lockedErr as AriHttpError).message).toContain("Another reviewer currently holds the claim");

    const authAdapter = new AriAdapter({
      baseUrl: "https://ari.hackclub.com",
      cookie: "ari_session=expired",
      fetch: mockFetch(() => new Response("unauthorized", { status: 401 })),
    });
    await expect(authAdapter.saveDraft("prog1", "sub1", draft)).rejects.toBeInstanceOf(AriAuthError);
  });
});
