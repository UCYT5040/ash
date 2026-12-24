import type { DecisionProvider } from "../config/store";
import { createGeminiClient } from "./providers/gemini";
import { createJevClient } from "./providers/jev";
import type { DecisionClient } from "./types";

export interface CreateDecisionClientOptions {
  provider: DecisionProvider;
  endpoint: string;
  model: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export function createDecisionClient(options: CreateDecisionClientOptions): DecisionClient {
  if (options.provider === "jev") {
    return createJevClient({
      endpoint: options.endpoint,
      model: options.model,
      apiKey: options.apiKey,
      fetch: options.fetch,
    });
  }
  return createGeminiClient({
    endpoint: options.endpoint,
    model: options.model,
    apiKey: options.apiKey,
    fetch: options.fetch,
  });
}
