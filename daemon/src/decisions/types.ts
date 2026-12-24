import type { DecisionProvider } from "../config/store";

export type DecisionInputPart =
  | { type: "text"; text: string }
  | { type: "image"; data: Uint8Array; mimeType: string };

export type DecisionQuestion =
  | {
      type: "noul";
      instructions: string;
      criteria?: {
        true?: string;
        false?: string;
      };
    }
  | {
      type: "choice";
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      type: "score";
      instructions: string;
      criteria: string[];
    };

export type DecisionAnswer =
  | {
      type: "noul";
      noul: number;
      confidence: number;
    }
  | {
      type: "choice";
      choice: string;
      confidence: number;
      probabilities: Record<string, number>;
    }
  | {
      type: "score";
      score: number;
      confidence: number;
      legend: Record<string, string>;
      probabilities: Record<string, number>;
    };

export interface DecisionUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface DecisionRequest {
  input: string | readonly DecisionInputPart[];
  questions: Record<string, DecisionQuestion>;
  signal?: AbortSignal;
}

export interface DecisionResult {
  provider: DecisionProvider;
  model: string;
  answers: Record<string, DecisionAnswer>;
  usage?: DecisionUsage;
}

export interface DecisionClient {
  readonly provider: DecisionProvider;
  readonly endpoint: string;
  readonly model: string;
  decide(request: DecisionRequest): Promise<DecisionResult>;
}

export class DecisionError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(message: string, code = "DECISION_ERROR", exitCode = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = "DecisionError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function normalizeInputParts(input: DecisionRequest["input"]): DecisionInputPart[] {
  if (typeof input === "string") {
    return [{ type: "text", text: input }];
  }
  return [...input];
}
