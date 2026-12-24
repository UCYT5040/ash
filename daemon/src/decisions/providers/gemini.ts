import { z } from "zod";
import {
  DecisionError,
  normalizeInputParts,
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResult,
} from "../types";

const geminiAnswerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("noul"),
    noul: z.number(),
    confidence: z.number(),
  }),
  z.object({
    type: z.literal("choice"),
    choice: z.string(),
    confidence: z.number(),
    probabilities: z.record(z.number()),
  }),
  z.object({
    type: z.literal("score"),
    score: z.number(),
    confidence: z.number(),
    legend: z.record(z.string()),
    probabilities: z.record(z.number()),
  }),
]);

const geminiResponseSchema = z.object({
  answers: z.record(geminiAnswerSchema).optional(),
  prompt_feedback: z
    .object({
      block_reason: z.string().optional(),
      block_reason_message: z.string().optional(),
    })
    .optional(),
  usage: z
    .object({
      total_input_tokens: z.number().optional(),
      total_output_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
});

function mapGeminiQuestion(question: DecisionQuestion): Record<string, unknown> {
  if (question.type === "noul") {
    const criteria: Record<string, string> = {};
    if (question.criteria?.true) {
      criteria.true_description = question.criteria.true;
    }
    if (question.criteria?.false) {
      criteria.false_description = question.criteria.false;
    }
    return {
      type: "noul",
      instructions: question.instructions,
      ...(Object.keys(criteria).length > 0 ? { criteria } : {}),
    };
  }
  return {
    type: question.type,
    instructions: question.instructions,
    criteria: question.criteria,
  };
}

export interface GeminiClientOptions {
  endpoint: string;
  model: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export function createGeminiClient(options: GeminiClientOptions): DecisionClient {
  const fetchImpl = options.fetch ?? fetch;

  return {
    provider: "gemini",
    endpoint: options.endpoint,
    model: options.model,
    async decide(request: DecisionRequest): Promise<DecisionResult> {
      const parts = normalizeInputParts(request.input);
      const inputBlocks = parts.map((part) => {
        if (part.type === "text") {
          return { type: "text", text: part.text };
        }
        return {
          type: "image",
          data: Buffer.from(part.data).toString("base64"),
          mime_type: part.mimeType,
        };
      });

      const input =
        inputBlocks.length === 1 && inputBlocks[0]?.type === "text"
          ? inputBlocks[0].text
          : inputBlocks;

      const questions: Record<string, Record<string, unknown>> = {};
      for (const [id, question] of Object.entries(request.questions)) {
        questions[id] = mapGeminiQuestion(question);
      }

      let res: Response;
      try {
        res = await fetchImpl(options.endpoint, {
          method: "POST",
          headers: {
            "x-goog-api-key": options.apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: options.model,
            input,
            questions,
          }),
          signal: request.signal,
        });
      } catch (err) {
        throw new DecisionError(
          `Gemini Decisions API network error: ${err instanceof Error ? err.message : String(err)}`,
          "DECISION_NETWORK_ERROR",
          1,
          { cause: err },
        );
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new DecisionError(
          `Gemini Decisions API returned HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
          res.status === 401 || res.status === 403 ? "DECISION_AUTH_ERROR" : "DECISION_HTTP_ERROR",
          res.status === 401 || res.status === 403 ? 3 : 1,
        );
      }

      let json: unknown;
      try {
        json = await res.json();
      } catch (err) {
        throw new DecisionError(
          `Invalid JSON from Gemini Decisions API: ${err instanceof Error ? err.message : String(err)}`,
          "DECISION_PARSE_ERROR",
          1,
          { cause: err },
        );
      }

      const parsed = geminiResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new DecisionError(
          `Unexpected Gemini Decisions API response: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
          "DECISION_PARSE_ERROR",
        );
      }

      const blockReason = parsed.data.prompt_feedback?.block_reason;
      if (blockReason) {
        const detail = parsed.data.prompt_feedback?.block_reason_message;
        throw new DecisionError(
          `Gemini Decisions blocked input (${blockReason})${detail ? `: ${detail}` : ""}`,
          "DECISION_BLOCKED",
        );
      }

      const answers: Record<string, DecisionAnswer> = parsed.data.answers ?? {};
      const usage = parsed.data.usage
        ? {
            inputTokens: parsed.data.usage.total_input_tokens,
            outputTokens: parsed.data.usage.total_output_tokens,
            totalTokens: parsed.data.usage.total_tokens,
          }
        : undefined;

      return {
        provider: "gemini",
        model: options.model,
        answers,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
