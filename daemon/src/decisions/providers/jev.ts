import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeImageForJev } from "../image";
import {
  DecisionError,
  normalizeInputParts,
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResult,
} from "../types";

const jevAnswerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("noul"),
    noul: z.number(),
    confidence: z.number().optional(),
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

const jevResponseSchema = z.object({
  model: z.string().optional(),
  answers: z.record(jevAnswerSchema),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

function mapJevQuestion(question: DecisionQuestion): Record<string, unknown> {
  if (question.type === "noul") {
    return {
      type: "noul",
      instructions: question.instructions,
      ...(question.criteria ? { criteria: question.criteria } : {}),
    };
  }
  return {
    type: question.type,
    instructions: question.instructions,
    criteria: question.criteria,
  };
}

export interface JevClientOptions {
  endpoint: string;
  model: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export function createJevClient(options: JevClientOptions): DecisionClient {
  const fetchImpl = options.fetch ?? fetch;

  return {
    provider: "jev",
    endpoint: options.endpoint,
    model: options.model,
    async decide(request: DecisionRequest): Promise<DecisionResult> {
      const parts = normalizeInputParts(request.input);
      const assets: Record<string, { type: "image"; format: "png" | "jpeg"; data_base64: string }> = {};
      let hasImages = false;

      const stateParts: string[] = [];
      for (const part of parts) {
        if (part.type === "text") {
          stateParts.push(part.text);
        } else {
          hasImages = true;
          const normalized = await normalizeImageForJev(part);
          const ref = randomUUID();
          assets[ref] = {
            type: "image",
            format: normalized.format,
            data_base64: Buffer.from(normalized.data).toString("base64"),
          };
          stateParts.push(ref);
        }
      }

      const state = !hasImages && stateParts.length === 1 ? stateParts[0]! : stateParts;

      const questions: Record<string, Record<string, unknown>> = {};
      for (const [id, question] of Object.entries(request.questions)) {
        questions[id] = mapJevQuestion(question);
      }

      const body: Record<string, unknown> = {
        model: options.model,
        state,
        questions,
      };
      if (hasImages) {
        body.assets = assets;
      }

      const headers: Record<string, string> = {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
      };
      if (hasImages) {
        headers["TypeSafe-Danger-Zone-Images"] = "true";
      }

      let res: Response;
      try {
        res = await fetchImpl(options.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } catch (err) {
        throw new DecisionError(
          `Jev API network error: ${err instanceof Error ? err.message : String(err)}`,
          "DECISION_NETWORK_ERROR",
          1,
          { cause: err },
        );
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new DecisionError(
          `Jev API returned HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
          res.status === 401 || res.status === 403 ? "DECISION_AUTH_ERROR" : "DECISION_HTTP_ERROR",
          res.status === 401 || res.status === 403 ? 3 : 1,
        );
      }

      let json: unknown;
      try {
        json = await res.json();
      } catch (err) {
        throw new DecisionError(
          `Invalid JSON from Jev API: ${err instanceof Error ? err.message : String(err)}`,
          "DECISION_PARSE_ERROR",
          1,
          { cause: err },
        );
      }

      const parsed = jevResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new DecisionError(
          `Unexpected Jev API response: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
          "DECISION_PARSE_ERROR",
        );
      }

      const answers: Record<string, DecisionAnswer> = {};
      for (const [id, ans] of Object.entries(parsed.data.answers)) {
        if (ans.type === "noul") {
          answers[id] = {
            type: "noul",
            noul: ans.noul,
            confidence: ans.confidence ?? Math.max(ans.noul, 1 - ans.noul),
          };
        } else {
          answers[id] = ans;
        }
      }

      const usage = parsed.data.usage
        ? {
            inputTokens: parsed.data.usage.input_tokens,
            outputTokens: parsed.data.usage.output_tokens,
            totalTokens:
              parsed.data.usage.input_tokens !== undefined &&
              parsed.data.usage.output_tokens !== undefined
                ? parsed.data.usage.input_tokens + parsed.data.usage.output_tokens
                : undefined,
          }
        : undefined;

      return {
        provider: "jev",
        model: parsed.data.model ?? options.model,
        answers,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
