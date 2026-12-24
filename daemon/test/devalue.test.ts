import { describe, expect, test } from "bun:test";
import {
  buildDataUrl,
  decodeDevaluePayload,
  DevalueDecodeError,
  mergeDataNodes,
  parseDataResponseText,
} from "../src/ari/devalue";

describe("ari/devalue", () => {
  test("buildDataUrl appends __data.json while preserving query params", () => {
    expect(buildDataUrl("https://ari.hackclub.com", "/")).toBe(
      "https://ari.hackclub.com/__data.json",
    );
    expect(buildDataUrl("https://ari.hackclub.com", "/p/summer/queue?page=2&sort=hours")).toBe(
      "https://ari.hackclub.com/p/summer/queue/__data.json?page=2&sort=hours",
    );
    expect(buildDataUrl("https://ari.hackclub.com", "/p/summer/queue/")).toBe(
      "https://ari.hackclub.com/p/summer/queue/__data.json",
    );
    expect(buildDataUrl("https://ari.hackclub.com", "/p/summer/queue/__data.json?page=1")).toBe(
      "https://ari.hackclub.com/p/summer/queue/__data.json?page=1",
    );
  });

  test("buildDataUrl rejects cross-origin URLs", () => {
    expect(() => buildDataUrl("https://ari.hackclub.com", "https://evil.example/foo")).toThrow(
      DevalueDecodeError,
    );
  });

  test("parseDataResponseText reads the first line of NDJSON streamed responses", () => {
    const raw = `{"type":"data","nodes":[]}\n{"type":"chunk","id":1,"data":[]}\n`;
    expect(parseDataResponseText(raw)).toEqual({ type: "data", nodes: [] });
  });

  test("decodeDevaluePayload unflattens data nodes, skips nulls, and merges left-to-right", () => {
    const envelope = {
      type: "data",
      nodes: [
        { type: "skip" },
        null,
        {
          type: "data",
          data: [{ program: 1, pending: 2 }, "summer", 12],
        },
        {
          type: "data",
          data: [{ total: 1, liveChecks: 2 }, 5, ["Promise", 3], 0],
        },
      ],
    };

    const decoded = decodeDevaluePayload(envelope);
    expect(decoded.type).toBe("data");
    if (decoded.type !== "data") return;
    expect(decoded.nodes).toHaveLength(4);
    expect(decoded.nodes[1]).toEqual({ type: "skip", data: null });
    expect(mergeDataNodes(decoded.nodes)).toEqual({
      program: "summer",
      pending: 12,
      total: 5,
      liveChecks: null,
    });
  });

  test("decodeDevaluePayload preserves redirect and error envelopes", () => {
    expect(decodeDevaluePayload({ type: "redirect", location: "/login" })).toEqual({
      type: "redirect",
      status: 302,
      location: "/login",
    });

    expect(decodeDevaluePayload({ type: "redirect", status: 303, location: "/home" })).toEqual({
      type: "redirect",
      status: 303,
      location: "/home",
    });

    expect(
      decodeDevaluePayload({ type: "error", status: 404, error: { message: "Not found" } }),
    ).toEqual({
      type: "error",
      status: 404,
      error: { message: "Not found" },
    });
  });

  test("decodeDevaluePayload throws on invalid envelope shape", () => {
    expect(() => decodeDevaluePayload({ bogus: true })).toThrow(DevalueDecodeError);
  });
});
