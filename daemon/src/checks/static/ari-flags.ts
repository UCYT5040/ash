import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

const KNOWN_FLAG_KINDS = new Set([
  "DOUBLE_DIP",
  "FRAUD",
  "NO_README",
  "PLAGIARISM",
  "PHANTOM_FILES",
  "MARATHON_SESSION",
  "HOURS_REUSE",
  "IDLE_DEVLOG",
  "HACKATIME_BANNED",
]);

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

interface FraudAssessment {
  benignPass: boolean;
  reasons: string[];
}

function assessFraudFlag(
  title: string,
  what: string,
  matched: readonly { key: string; value: string }[],
): FraudAssessment {
  const reasons: string[] = [];
  const lowerTitle = title.toLowerCase();
  const lowerWhat = what.toLowerCase();

  if (!lowerTitle.includes("passed fraud review")) {
    reasons.push(title);
  }
  if (/fail|error|http\s*[45]\d\d|not retrying|reject|pending/i.test(what)) {
    reasons.push("fraud review filing/status issue");
  }

  for (const row of matched) {
    const keyLower = row.key.toLowerCase();
    const valLower = row.value.toLowerCase();
    if (keyLower.includes("deflated") && !/^0+(\.0+)?\s*(h|m|s)?$/.test(valLower.trim())) {
      reasons.push(`deflated ${row.value}`);
    }
    if (keyLower.includes("deflation reason") && valLower.trim() && valLower.trim() !== "n/a") {
      reasons.push(`reason: ${row.value}`);
    }
    const scoreMatch = row.value.match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*10\s*$/);
    if (scoreMatch && scoreMatch[1]) {
      const score = Number.parseFloat(scoreMatch[1]);
      if (Number.isFinite(score) && score < 7) {
        reasons.push(`low score ${row.value} (${row.key})`);
      }
    }
  }

  // Fallback check on `what` text in case matched rows are absent.
  if (reasons.length === 0 && /\b\d+(?:\.\d+)?\s*(?:h|hr|hrs|m|min)\s+deflated\b/i.test(lowerWhat)) {
    reasons.push("mentions deflated time");
  }

  return {
    benignPass: reasons.length === 0,
    reasons,
  };
}

function doubleDipHasNoNewTime(
  what: string,
  matched: readonly { key: string; value: string }[],
): boolean {
  for (const row of matched) {
    if (row.key.toLowerCase().includes("new on this ship")) {
      const val = row.value.trim().toLowerCase();
      if (val === "0" || val === "0m" || val === "0h" || val === "0s" || val === "none") {
        return true;
      }
    }
  }
  return /\bnothing on this ship is new\b|\bno new time\b|\b0m is new\b|\b0h is new\b/i.test(what);
}

export const ariFlagsCheck = defineCheck({
  id: "ari-flags",
  title: "Ari automated flags",
  description:
    "Surfaces all active Ari automated flags (with full details and matched rows), AI-discounted time, and notable submission metadata without dismissing any flag.",
  tier: "static",
  severity: "warning",
  run({ project }) {
    const warnings = project.warnings;
    const aiDiscountSec = project.hours.aiDiscountedSeconds;
    const meta = project.ship.meta ?? {};

    const evidence: CheckEvidence[] = [];
    const actionableSummaries: string[] = [];
    const infoNotes: string[] = [];

    for (const warning of warnings) {
      const kind = warning.kind;
      const isKnown = KNOWN_FLAG_KINDS.has(kind);
      const header = `[${kind}/${warning.severity}] ${warning.title}`;

      if (kind === "FRAUD") {
        const assessment = assessFraudFlag(warning.title, warning.what, warning.matched);
        if (assessment.benignPass) {
          infoNotes.push("FRAUD: passed cleanly");
        } else {
          actionableSummaries.push(
            `FRAUD (${assessment.reasons.join("; ")})`,
          );
        }
      } else if (kind === "DOUBLE_DIP") {
        const noNew = doubleDipHasNoNewTime(warning.what, warning.matched);
        actionableSummaries.push(
          noNew ? "DOUBLE_DIP (0 new time — likely reject)" : "DOUBLE_DIP",
        );
      } else if (kind === "HACKATIME_BANNED") {
        actionableSummaries.push(`HACKATIME_BANNED (${warning.title})`);
      } else {
        actionableSummaries.push(isKnown ? kind : `${kind} (unknown kind)`);
      }

      const detailParts = [
        warning.what.trim(),
        warning.action ? `Action: ${warning.action.trim()}` : "",
      ].filter(Boolean);

      evidence.push({
        type: "text",
        label: header,
        value: detailParts.join(" | "),
      });

      for (const match of warning.matched) {
        evidence.push({
          type: "text",
          label: `  ${kind} match: ${match.key}`,
          value: match.value,
        });
      }
    }

    if (aiDiscountSec > 0) {
      const formatted = formatDuration(aiDiscountSec);
      evidence.push({
        type: "metric",
        label: "aiDiscountedSeconds",
        value: String(aiDiscountSec),
      });
      actionableSummaries.push(`AI-discounted ${formatted}`);
    }

    const tutorialNote = meta["Phantom tutorial"];
    if (typeof tutorialNote === "string" && tutorialNote.trim().length > 0) {
      evidence.push({
        type: "text",
        label: "meta: Phantom tutorial",
        value: tutorialNote.trim(),
      });
      actionableSummaries.push("tutorial project");
    }

    const shippedNotFunctional = meta["shipped_not_functional"];
    if (
      typeof shippedNotFunctional === "string" &&
      shippedNotFunctional.trim().toLowerCase() === "true"
    ) {
      evidence.push({
        type: "text",
        label: "meta: shipped_not_functional",
        value: shippedNotFunctional.trim(),
      });
      actionableSummaries.push("marked shipped_not_functional");
    }

    if (actionableSummaries.length > 0) {
      return {
        status: "warn",
        summary: `Ari flags require attention: ${actionableSummaries.join(", ")}.`,
        evidence,
      };
    }

    if (infoNotes.length > 0) {
      return {
        status: "pass",
        summary: `No actionable Ari flags (${infoNotes.join("; ")}).`,
        evidence,
      };
    }

    return {
      status: "pass",
      summary: "No Ari automated flags or AI-discounted hours.",
      evidence,
    };
  },
});
