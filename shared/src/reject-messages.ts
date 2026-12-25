import { z } from "zod";

export const rejectMessageJoinStyleSchema = z.enum(["spaces", "lines", "bullets"]);
export type RejectMessageJoinStyle = z.infer<typeof rejectMessageJoinStyleSchema>;

export interface BlockingCheckTemplateSpec {
  id: string;
  title: string;
  defaultMessage: string;
}

export const BLOCKING_CHECK_CATALOG: readonly BlockingCheckTemplateSpec[] = [
  {
    id: "repo-url",
    title: "Repository URL reachable",
    defaultMessage:
      "Your repository URL could not be reached or cloned — please make sure the repository is public and the link is valid.",
  },
  {
    id: "source-code",
    title: "Source code present",
    defaultMessage: "Please push your project's source code to the repository.",
  },
  {
    id: "demo-host",
    title: "Demo host accepted",
    defaultMessage:
      "Please host your demo on an accepted platform (not the repository itself or a disallowed host).",
  },
  {
    id: "readme-exists",
    title: "README present",
    defaultMessage: "Please add a README!",
  },
  {
    id: "screenshot-shows-program",
    title: "Screenshot shows program working",
    defaultMessage: "Please include a screenshot that clearly shows your program working.",
  },
  {
    id: "block-coding",
    title: "Not block coding (Scratch)",
    defaultMessage: "Block coding projects (such as Scratch) are not eligible for submission.",
  },
];

const DEFAULT_MESSAGE_BY_CHECK_ID = new Map(
  BLOCKING_CHECK_CATALOG.map((spec) => [spec.id, spec.defaultMessage]),
);

export const RejectMessagesConfigSchema = z.object({
  rejectionLeadIn: z.string(),
  changesLeadIn: z.string(),
  rejectionExit: z.string(),
  changesExit: z.string(),
  joinStyle: rejectMessageJoinStyleSchema,
  checkMessages: z.record(z.string()),
});
export type RejectMessagesConfig = z.infer<typeof RejectMessagesConfigSchema>;

export const ReviewerPreferencesSchema = z.object({
  rejectMessages: RejectMessagesConfigSchema,
});
export type ReviewerPreferences = z.infer<typeof ReviewerPreferencesSchema>;

export function defaultRejectMessagesConfig(): RejectMessagesConfig {
  const checkMessages: Record<string, string> = {};
  for (const spec of BLOCKING_CHECK_CATALOG) {
    checkMessages[spec.id] = spec.defaultMessage;
  }
  return {
    rejectionLeadIn: "Hi,",
    changesLeadIn: "Hi,",
    rejectionExit: "Fix and reship!",
    changesExit: "Fix and reship!",
    joinStyle: "bullets",
    checkMessages,
  };
}

export function resolveRejectMessagesConfig(
  partial?: Partial<RejectMessagesConfig> | null,
): RejectMessagesConfig {
  const defaults = defaultRejectMessagesConfig();
  if (!partial) return defaults;

  const checkMessages: Record<string, string> = { ...defaults.checkMessages };
  if (partial.checkMessages) {
    for (const [id, msg] of Object.entries(partial.checkMessages)) {
      if (typeof msg === "string") {
        checkMessages[id] = msg;
      }
    }
  }

  return {
    rejectionLeadIn:
      typeof partial.rejectionLeadIn === "string"
        ? partial.rejectionLeadIn
        : defaults.rejectionLeadIn,
    changesLeadIn:
      typeof partial.changesLeadIn === "string" ? partial.changesLeadIn : defaults.changesLeadIn,
    rejectionExit:
      typeof partial.rejectionExit === "string" ? partial.rejectionExit : defaults.rejectionExit,
    changesExit:
      typeof partial.changesExit === "string" ? partial.changesExit : defaults.changesExit,
    joinStyle: partial.joinStyle ?? defaults.joinStyle,
    checkMessages,
  };
}

export function defaultReviewerPreferences(): ReviewerPreferences {
  return { rejectMessages: defaultRejectMessagesConfig() };
}

export function resolveReviewerPreferences(
  partial?: { rejectMessages?: Partial<RejectMessagesConfig> | null } | null,
): ReviewerPreferences {
  return {
    rejectMessages: resolveRejectMessagesConfig(partial?.rejectMessages),
  };
}

export interface RejectionMessageCheckInput {
  checkId: string;
  title?: string;
  summary?: string;
}

export function formatRejectionMessage(
  config: RejectMessagesConfig,
  input: {
    decision: "rejected" | "changes";
    failedChecks: readonly RejectionMessageCheckInput[];
  },
): string {
  const leadIn = (
    input.decision === "changes" ? config.changesLeadIn : config.rejectionLeadIn
  ).trim();
  const exit = (input.decision === "changes" ? config.changesExit : config.rejectionExit).trim();

  const seen = new Set<string>();
  const messages: string[] = [];
  for (const check of input.failedChecks) {
    const raw =
      config.checkMessages[check.checkId]?.trim() ||
      DEFAULT_MESSAGE_BY_CHECK_ID.get(check.checkId)?.trim() ||
      check.summary?.trim() ||
      check.title?.trim() ||
      "";
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    messages.push(raw);
  }

  if (config.joinStyle === "spaces") {
    return [leadIn, ...messages, exit].filter(Boolean).join(" ");
  }

  const lines: string[] = [];
  if (leadIn) lines.push(leadIn);
  for (const msg of messages) {
    lines.push(config.joinStyle === "bullets" ? `- ${msg}` : msg);
  }
  if (exit) lines.push(exit);
  return lines.join("\n");
}
