import path from "node:path";
import type { CheckEvidence } from "@ash/shared";
import sharp from "sharp";
import { fetchImage } from "../../decisions/image";
import { DecisionError } from "../../decisions/types";
import { defineCheck } from "../types";

export const SCREENSHOT_PASS_NOUL = 0.7;
export const SCREENSHOT_FAIL_NOUL = 0.4;
export const SCREENSHOT_CHOICE_FAIL_CONFIDENCE = 0.75;

const BLOCKED_SCREENSHOT_EXTENSIONS = new Map<string, string>([
  [".mp4", "video file (.mp4); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".webm", "video file (.webm); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".mov", "video file (.mov); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".avi", "video file (.avi); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".mkv", "video file (.mkv); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".m4v", "video file (.m4v); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".gif", "animated image format (.gif); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".apng", "animated image format (.apng); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".pdf", "document (.pdf); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".zip", "archive (.zip); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".html", "webpage (.html); screenshots must be a still image (PNG, JPEG, or static WebP)"],
  [".htm", "webpage (.htm); screenshots must be a still image (PNG, JPEG, or static WebP)"],
]);

export function checkStaticScreenshotExtension(rawUrl: string): { reason: string } | null {
  let pathname: string;
  try {
    pathname = new URL(rawUrl.trim()).pathname;
  } catch {
    return null;
  }
  const ext = path.posix.extname(pathname).toLowerCase();
  if (!ext) return null;
  const reason = BLOCKED_SCREENSHOT_EXTENSIONS.get(ext);
  return reason ? { reason: `Screenshot URL is a ${reason}` } : null;
}

const IMAGE_KIND_LABELS: Record<string, string> = {
  working_program: "working program",
  code_only: "code editor / source code only",
  logo_or_branding: "logo, icon, or title card only",
  unrelated: "unrelated image",
  error_or_blank: "blank screen or error page",
};

export const screenshotShowsProgramCheck = defineCheck({
  id: "screenshot-shows-program",
  title: "Screenshot shows program working",
  description:
    "Statically rejects non-image and animated screenshots (videos, GIFs, APNGs, documents), then uses a configured decision provider (Jev or Gemini Decisions) to verify the submission screenshot shows the working program (code is allowed if the program is also shown working).",
  tier: "static",
  severity: "blocker",
  optionalRequires: ["decisions"],
  async run({ project, decisions, decisionsReason, signal }) {
    const screenshotUrl = project.ship.thumbnailUrl?.trim();
    if (!screenshotUrl) {
      return {
        status: "skip",
        summary: "No submission screenshot (thumbnailUrl) provided.",
      };
    }

    const extIssue = checkStaticScreenshotExtension(screenshotUrl);
    if (extIssue) {
      return {
        status: "fail",
        summary: extIssue.reason,
        evidence: [
          { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
          { type: "text", label: "reason", value: extIssue.reason },
        ],
      };
    }

    if (!decisions) {
      return {
        status: "skip",
        summary:
          decisionsReason ??
          "Skipped: no decision provider configured (run `ash decisions login`).",
      };
    }

    let image: Awaited<ReturnType<typeof fetchImage>>;
    try {
      image = await fetchImage(screenshotUrl, { signal });
    } catch (err) {
      if (err instanceof DecisionError && err.code === "IMAGE_INVALID") {
        return {
          status: "fail",
          summary: `Screenshot URL did not return a valid still image: ${err.message}`,
          evidence: [
            { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
            { type: "text", label: "errorCode", value: err.code },
          ],
        };
      }
      throw err;
    }

    if (image.mimeType === "image/gif") {
      return {
        status: "fail",
        summary: "Screenshot is a GIF image; animated formats are not allowed. Please upload a still PNG, JPEG, or WebP.",
        evidence: [
          { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
          { type: "text", label: "mimeType", value: image.mimeType },
        ],
      };
    }

    try {
      const meta = await sharp(image.data, { animated: true }).metadata();
      if ((meta.pages ?? 1) > 1) {
        return {
          status: "fail",
          summary: `Screenshot is an animated image (${meta.pages} frames); please upload a still PNG, JPEG, or WebP.`,
          evidence: [
            { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
            { type: "text", label: "mimeType", value: image.mimeType },
            { type: "metric", label: "pages", value: String(meta.pages) },
          ],
        };
      }
    } catch {
      return {
        status: "fail",
        summary: "Screenshot could not be decoded as a valid still image.",
        evidence: [
          { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
          { type: "text", label: "mimeType", value: image.mimeType },
        ],
      };
    }

    const contextLines = [
      `Submission title: ${project.ship.title}`,
      `Track: ${project.ship.track}`,
    ];
    if (project.ship.description) {
      contextLines.push(`Description: ${project.ship.description.slice(0, 500)}`);
    }

    const result = await decisions.decide({
      input: [
        { type: "text", text: contextLines.join("\n") },
        { type: "image", data: image.data, mimeType: image.mimeType },
      ],
      questions: {
        shows_working_program: {
          type: "noul",
          instructions:
            "Does this screenshot show the submitted program actually running/working? " +
            "Code, terminals, or an IDE are OK ONLY if the working program itself (UI, game, CLI output, rendered result, etc.) is also visibly shown in the same screenshot. " +
            "Answer no for code-only screenshots with no visible program output, standalone logos/icons/banners, unrelated photos/memes, or blank/error pages.",
          criteria: {
            true: "The running or rendered program itself is visibly shown (even if code/editor is also visible alongside it).",
            false: "Only source code/editor is shown without the program running, or it is just a logo, unrelated image, placeholder, or blank/error screen.",
          },
        },
        image_kind: {
          type: "choice",
          instructions: "Classify what this submission screenshot primarily shows.",
          criteria: {
            working_program:
              "Shows the program itself working/running (UI, game, visualization, or active CLI output), optionally with code visible in the same screenshot.",
            code_only: "Shows only source code, a code editor, or a repo file tree without the program running.",
            logo_or_branding: "Shows only a logo, app icon, banner, or title card without the program interface/output.",
            unrelated: "Shows an unrelated image, meme, stock photo, or non-project content.",
            error_or_blank: "Shows a blank screen, loading spinner, broken page, or crash/error message.",
          },
        },
      },
      signal,
    });

    const noulAns = result.answers.shows_working_program;
    const choiceAns = result.answers.image_kind;
    if (!noulAns || noulAns.type !== "noul" || !choiceAns || choiceAns.type !== "choice") {
      return {
        status: "error",
        summary: "Decision provider returned unexpected answer shapes for screenshot check.",
        evidence: [
          { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
          { type: "text", label: "provider", value: `${result.provider}/${result.model}` },
        ],
      };
    }

    const pWorking = noulAns.noul;
    const kind = choiceAns.choice;
    const kindConfidence = choiceAns.confidence;
    const kindLabel = IMAGE_KIND_LABELS[kind] ?? kind;

    const evidence: CheckEvidence[] = [
      { type: "screenshot", label: "thumbnailUrl", value: screenshotUrl },
      { type: "text", label: "provider", value: `${result.provider}/${result.model}` },
      { type: "metric", label: "showsWorkingProgram", value: pWorking.toFixed(3) },
      { type: "text", label: "imageKind", value: kind },
      { type: "metric", label: "choiceConfidence", value: kindConfidence.toFixed(3) },
      ...Object.entries(choiceAns.probabilities)
        .sort((a, b) => b[1] - a[1])
        .map(([option, prob]) => ({
          type: "metric" as const,
          label: `prob:${option}`,
          value: prob.toFixed(3),
        })),
    ];

    if (pWorking >= SCREENSHOT_PASS_NOUL && kind === "working_program") {
      return {
        status: "pass",
        summary: `Screenshot shows the working program (p=${pWorking.toFixed(2)}, kind=${kindLabel}).`,
        evidence,
      };
    }

    if (
      pWorking < SCREENSHOT_FAIL_NOUL ||
      (kind !== "working_program" && kindConfidence >= SCREENSHOT_CHOICE_FAIL_CONFIDENCE)
    ) {
      return {
        status: "fail",
        summary: `Screenshot does not appear to show the working program: ${kindLabel} (p=${pWorking.toFixed(2)}, confidence=${kindConfidence.toFixed(2)}).`,
        evidence,
      };
    }

    return {
      status: "warn",
      summary: `Uncertain whether screenshot shows the working program (p=${pWorking.toFixed(2)}, kind=${kindLabel}, confidence=${kindConfidence.toFixed(2)}).`,
      evidence,
    };
  },
});
