import { describe, expect, test } from "bun:test";
import { formatDuration, formatTable, OutputWriter, truncate } from "../src/cli/output";

function createBufferStreams() {
  let stdout = "";
  let stderr = "";
  return {
    streams: {
      stdout: {
        write(chunk: string | Uint8Array) {
          stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
      stderr: {
        write(chunk: string | Uint8Array) {
          stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("cli/output", () => {
  test("writes data JSON to stdout and logs to stderr in --json mode", () => {
    const buf = createBufferStreams();
    const out = new OutputWriter({ json: true, streams: buf.streams });
    out.info("fetching...");
    out.warn("careful");
    out.data({ ok: true, count: 3 }, () => "human text");

    expect(JSON.parse(buf.getStdout())).toEqual({ ok: true, count: 3 });
    expect(buf.getStderr()).toContain("fetching...");
    expect(buf.getStderr()).toContain("warn: careful");
  });

  test("writes formatted human text to stdout when --json is false", () => {
    const buf = createBufferStreams();
    const out = new OutputWriter({ json: false, streams: buf.streams });
    out.data({ count: 2 }, (v) => `count=${v.count}`);

    expect(buf.getStdout()).toBe("count=2\n");
    expect(buf.getStderr()).toBe("");
  });

  test("formats structured errors to stderr in --json mode", () => {
    const buf = createBufferStreams();
    const out = new OutputWriter({ json: true, streams: buf.streams });
    out.formatError({ code: "AUTH_REQUIRED", message: "login first", exitCode: 3 });

    expect(buf.getStdout()).toBe("");
    expect(JSON.parse(buf.getStderr())).toEqual({
      error: { code: "AUTH_REQUIRED", message: "login first" },
    });
  });

  test("formats durations, truncation, and aligned tables", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(300)).toBe("5m");
    expect(formatDuration(7200)).toBe("2h");
    expect(formatDuration(5400)).toBe("1h 30m");

    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello world", 6)).toBe("hello…");

    const table = formatTable(["ID", "NAME"], [["1", "Ada"], ["100", "Grace"]]);
    expect(table).toContain("ID   NAME");
    expect(table).toContain("100  Grace");
  });
});
