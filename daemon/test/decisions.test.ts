import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { createDecisionClient } from "../src/decisions/client";
import {
  JEV_MAX_IMAGE_DIM,
  JEV_MIN_IMAGE_DIM,
  normalizeImageForJev,
} from "../src/decisions/image";
import { DecisionError } from "../src/decisions/types";

function mockFetch(
  handler: (input: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
}

describe("decisions/image", () => {
  test("converts WebP to PNG and scales oversized images down to <= 1568px", async () => {
    const bigWebp = await sharp({
      create: { width: 2000, height: 1000, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .webp()
      .toBuffer();

    const normalized = await normalizeImageForJev({ data: new Uint8Array(bigWebp) });
    expect(normalized.format).toBe("png");
    expect(normalized.width).toBe(JEV_MAX_IMAGE_DIM);
    expect(normalized.height).toBe(784);
  });

  test("upscales undersized images to at least 280px per side", async () => {
    const tinyPng = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();

    const normalized = await normalizeImageForJev({ data: new Uint8Array(tinyPng) });
    expect(normalized.format).toBe("png");
    expect(normalized.width).toBe(JEV_MIN_IMAGE_DIM);
    expect(normalized.height).toBe(JEV_MIN_IMAGE_DIM);
  });

  test("pads extreme aspect ratios instead of exceeding 1568px", async () => {
    const banner = await sharp({
      create: { width: 2000, height: 100, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .png()
      .toBuffer();

    const normalized = await normalizeImageForJev({ data: new Uint8Array(banner) });
    expect(normalized.width).toBe(JEV_MAX_IMAGE_DIM);
    expect(normalized.height).toBe(JEV_MIN_IMAGE_DIM);
  });
});

describe("decisions/providers/jev", () => {
  test("sends Bearer auth, Danger-Zone-Images header, UUID asset ref, and synthesizes noul confidence", async () => {
    const png = await sharp({
      create: { width: 320, height: 320, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    let seenHeaders: Headers | null = null;
    let seenBody: Record<string, unknown> | null = null;

    const client = createDecisionClient({
      provider: "jev",
      endpoint: "https://api.typesafe.ai/v1/systemone",
      model: "jev-latest",
      apiKey: "jev-secret",
      fetch: mockFetch(async (_url, init) => {
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            model: "jev-1.16.0",
            answers: {
              shows_working_program: { type: "noul", noul: 0.88 },
              image_kind: {
                type: "choice",
                choice: "working_program",
                confidence: 0.91,
                probabilities: { working_program: 0.91, code_only: 0.09 },
              },
            },
            usage: { input_tokens: 120, output_tokens: 12 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    });

    const result = await client.decide({
      input: [
        { type: "text", text: "Test app" },
        { type: "image", data: new Uint8Array(png), mimeType: "image/png" },
      ],
      questions: {
        shows_working_program: {
          type: "noul",
          instructions: "Shows program?",
          criteria: { true: "yes", false: "no" },
        },
        image_kind: {
          type: "choice",
          instructions: "Kind?",
          criteria: { working_program: "app", code_only: "code" },
        },
      },
    });

    expect(seenHeaders!.get("authorization")).toBe("Bearer jev-secret");
    expect(seenHeaders!.get("typesafe-danger-zone-images")).toBe("true");
    expect(Array.isArray(seenBody!.state)).toBe(true);
    const assets = seenBody!.assets as Record<string, { type: string; format: string }>;
    const assetKeys = Object.keys(assets);
    expect(assetKeys).toHaveLength(1);
    expect((seenBody!.state as string[])[1]).toBe(assetKeys[0]);
    expect(assets[assetKeys[0]!]?.format).toBe("png");
    expect((seenBody!.questions as Record<string, { criteria: Record<string, string> }>).shows_working_program?.criteria).toEqual({
      true: "yes",
      false: "no",
    });

    expect(result.model).toBe("jev-1.16.0");
    expect(result.answers.shows_working_program).toEqual({
      type: "noul",
      noul: 0.88,
      confidence: 0.88,
    });
    expect(result.usage?.totalTokens).toBe(132);
  });
});

describe("decisions/providers/gemini", () => {
  test("sends x-goog-api-key, maps noul criteria, and sends inline image blocks", async () => {
    let seenHeaders: Headers | null = null;
    let seenBody: Record<string, unknown> | null = null;

    const client = createDecisionClient({
      provider: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
      model: "gemini-decision-2",
      apiKey: "gem-secret",
      fetch: mockFetch(async (_url, init) => {
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            answers: {
              shows_working_program: { type: "noul", noul: 0.2, confidence: 0.8 },
            },
            usage: { total_input_tokens: 90, total_output_tokens: 0, total_tokens: 90 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    });

    const result = await client.decide({
      input: [
        { type: "text", text: "Test app" },
        { type: "image", data: new Uint8Array([1, 2, 3]), mimeType: "image/webp" },
      ],
      questions: {
        shows_working_program: {
          type: "noul",
          instructions: "Shows program?",
          criteria: { true: "yes", false: "no" },
        },
      },
    });

    expect(seenHeaders!.get("x-goog-api-key")).toBe("gem-secret");
    expect((seenBody!.input as Array<{ type: string; mime_type?: string }>)[1]).toMatchObject({
      type: "image",
      mime_type: "image/webp",
    });
    expect(
      (seenBody!.questions as Record<string, { criteria: Record<string, string> }>).shows_working_program?.criteria,
    ).toEqual({
      true_description: "yes",
      false_description: "no",
    });
    expect(result.answers.shows_working_program).toEqual({
      type: "noul",
      noul: 0.2,
      confidence: 0.8,
    });
  });

  test("throws DecisionError when prompt_feedback.block_reason is set", async () => {
    const client = createDecisionClient({
      provider: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
      model: "gemini-decision-2",
      apiKey: "gem-secret",
      fetch: mockFetch(() =>
        new Response(
          JSON.stringify({
            answers: {},
            prompt_feedback: { block_reason: "SAFETY", block_reason_message: "blocked" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    });

    await expect(
      client.decide({
        input: "hello",
        questions: { q: { type: "noul", instructions: "ok?" } },
      }),
    ).rejects.toBeInstanceOf(DecisionError);
  });
});
