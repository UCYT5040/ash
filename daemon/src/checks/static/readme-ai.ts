import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";
import { loadReadme } from "./readme/load";

// AI READMEs often include Mermaid diagrams
const MERMAID_RE = /```mermaid[\s\S]*?```/i;
// Count all emojis using Intl.Segmenter
const EMOJI_THRESHOLD = 3;
// These emojis are especially common in AI-related repos
const EMOJI_PACK = new Set([
  "🚀",
  "✨",
  "✅",
  "❌",
  "🛠️",
  "⚠️",
  "📦",
  "🔧",
  "💡",
  "🔥",
  "🎯",
  "📝",
]);
const EMOJI_RE = /\p{Extended_Pictographic}/u;
// Headings prefixed with emojis are a very strong signal
const HEADINGS_RE = /^#{1,6}\s+.+$/gm;
// Smart typography patterns
const EM_DASH_RE = /—/g;
const SMART_TYPOGRAPHY_RE = /[“”‘’→≈]/g;
// ASCII directory trees
const TREE_LINE_RE = /^[│\s]*[├└]──/gm;
const ANNOTATED_TREE_LINE_RE = /[├└]──.*(?:#|\/\/)\s+\S+/gm;
// - **Bold**: lead in bullets
const BOLD_LEAD_BULLETS_RE = /^[\s]*[-*+]\s+\*\*(?:Lead|Important|Note)\*\*/gim;
// Boilerplate contribution text
const BOILERPLATE_CONTRIBUTION_RE =
  /git checkout -b feature\/AmazingFeature|Fork the (?:Project|Repository)[\s\S]{0,300}Open a Pull Request/i;
// Badge bloat
const BADGE_RE =
  /!\[[^\]]*\]\(https?:\/\/(?:img\.shields\.io|badgen\.net|badge\.fury\.io)[^)]*\)/gi;
// Small tables
const SMALL_TABLE_RE = /(?:^\|.+\|\s*$\n?){2,}/gm;
// Placeholders
const PLACEHOLDER_RE =
  /\b(?:yourusername|your-username|your_username|repo-name|your-repo|your_api_key|your-api-key)\b|<your-[a-z-]+>/gi;
// Annoying "Not just X, but Y" prose
const NOT_JUST_X_BUT_Y_RE =
  /\bnot (?:just|only|merely)\b[^.!?\n]{3,80}\bbut (?:also\s+)?\b/gi;
// Buzzwords
const BUZZWORD_RE =
  /\b(?:robust|scalable|seamless(?:ly)?|streamline[sd]?|leverage[sd]?|comprehensive|cutting-edge|empower(?:s|ing)?|intuitive|delve|elevate|effortless(?:ly)?|blazing(?:ly)?\s+fast)\b/gi;

const PASS_AI_CONFIDENCE = 0.2;
const WARN_AI_CONFIDENCE = 0.5;

/*
1 - Somewhat AI-related
3 - Frequently AI-related
5 - Very AI-related
*/
const SCORE_WEIGHTS = {
  hasMermaid: 3,
  emojiThreshold: 3,
  emojiPack: 5,
  headingEmoji: 5,
  emDash: 1,
  smartTypography: 1,
  asciiTree: 5,
  boldLeadBullets: 5,
  boilerplateContribution: 3,
  badge: 3,
  smallTable: 1,
  placeholder: 3,
  notJustXButY: 3,
  buzzword: 3,
};

function exponentialApproach(value: number, baseScore: number) {
  if (value < 0) value = 0;
  return baseScore + (1 - Math.exp(-value)) * (1 - baseScore);
}

export const readmeAiCheck = defineCheck({
  id: "readme-ai",
  title: "AI README",
  description: "Detects common AI-related patterns in the README.",
  tier: "static",
  severity: "warning",
  requires: ["repo"],
  async run({ repo }) {
    if (!repo) {
      return {
        status: "skip",
        summary: "Repository was not cloned.",
      };
    }

    const readme = await loadReadme(repo);

    if (!readme) {
      return {
        status: "skip",
        summary: "No README found.",
      };
    }

    const { file, content, trimmedLength } = readme;

    const hasMermaid = MERMAID_RE.test(content);
    const hasMermaidScore = hasMermaid ? 1 : 0;

    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const emojis = [...segmenter.segment(content)]
      .map((s) => s.segment)
      .filter((s) => EMOJI_RE.test(s));

    const emojiCount = emojis.length;
    const emojiThresholdScore =
      emojiCount >= EMOJI_THRESHOLD
        ? exponentialApproach(emojiCount - EMOJI_THRESHOLD, 0.5)
        : 0;

    const emojiPackCount = emojis.filter((e) => EMOJI_PACK.has(e)).length;
    const emojiPackScore =
      emojiPackCount > 0 ? exponentialApproach(emojiPackCount, 0.5) : 0;

    const headings = content.match(HEADINGS_RE) || [];
    const headingEmojiCount = headings.filter((h) => EMOJI_RE.test(h)).length;
    const headingEmojiScore =
      headingEmojiCount > 0 ? exponentialApproach(headingEmojiCount, 0.5) : 0;

    const emDashCount = (content.match(EM_DASH_RE) || []).length;
    const emDashScore =
      emDashCount > 0 ? exponentialApproach(emDashCount, 0.5) : 0;

    const smartTypographyCount = (content.match(SMART_TYPOGRAPHY_RE) || [])
      .length;
    const smartTypographyScore =
      smartTypographyCount > 0
        ? exponentialApproach(smartTypographyCount / 2, 0.0)
        : 0;

    const hasAsciiTree = TREE_LINE_RE.test(content);
    const hasAnnotatedTree = ANNOTATED_TREE_LINE_RE.test(content);
    const asciiTreeScore = hasAsciiTree ? (hasAnnotatedTree ? 1 : 0.5) : 0;

    const boldLeadBulletsCount = (content.match(BOLD_LEAD_BULLETS_RE) || [])
      .length;
    const boldLeadBulletsScore =
      boldLeadBulletsCount > 0
        ? exponentialApproach(boldLeadBulletsCount, 0.5)
        : 0;

    const hasBoilerplateContribution =
      BOILERPLATE_CONTRIBUTION_RE.test(content);
    const boilerplateContributionScore = hasBoilerplateContribution ? 1 : 0;

    const badgeCount = (content.match(BADGE_RE) || []).length;
    const badgeScore =
      badgeCount > 0 ? exponentialApproach(badgeCount / 2, 0.5) : 0;

    const smallTableCount = (content.match(SMALL_TABLE_RE) || []).length;
    const smallTableScore =
      smallTableCount > 0 ? exponentialApproach(smallTableCount, 0.75) : 0;

    const placeholderCount = (content.match(PLACEHOLDER_RE) || []).length;
    const placeholderScore =
      placeholderCount > 0 ? exponentialApproach(placeholderCount / 2, 0.0) : 0;

    const notJustXButYCount = (content.match(NOT_JUST_X_BUT_Y_RE) || []).length;
    const notJustXButYScore =
      notJustXButYCount > 0 ? exponentialApproach(notJustXButYCount, 0.5) : 0;

    const buzzwordCount = (content.match(BUZZWORD_RE) || []).length;
    const buzzwordScore =
      buzzwordCount > 0 ? exponentialApproach(buzzwordCount / 2, 0.5) : 0;

    const totalWeight = Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0);
    const weightedScore =
      hasMermaidScore * SCORE_WEIGHTS.hasMermaid +
      emojiThresholdScore * SCORE_WEIGHTS.emojiThreshold +
      emojiPackScore * SCORE_WEIGHTS.emojiPack +
      headingEmojiScore * SCORE_WEIGHTS.headingEmoji +
      emDashScore * SCORE_WEIGHTS.emDash +
      smartTypographyScore * SCORE_WEIGHTS.smartTypography +
      asciiTreeScore * SCORE_WEIGHTS.asciiTree +
      boldLeadBulletsScore * SCORE_WEIGHTS.boldLeadBullets +
      boilerplateContributionScore * SCORE_WEIGHTS.boilerplateContribution +
      badgeScore * SCORE_WEIGHTS.badge +
      smallTableScore * SCORE_WEIGHTS.smallTable +
      placeholderScore * SCORE_WEIGHTS.placeholder +
      notJustXButYScore * SCORE_WEIGHTS.notJustXButY +
      buzzwordScore * SCORE_WEIGHTS.buzzword;

    const confidence = weightedScore / totalWeight;

    const metrics: CheckEvidence[] = [
      { type: "metric", label: "confidence", value: confidence.toFixed(3) },
      {
        type: "metric",
        label: "hasMermaid",
        value: hasMermaid ? "true" : "false",
      },
      { type: "metric", label: "emojiCount", value: String(emojiCount) },
      {
        type: "metric",
        label: "emojiPackCount",
        value: String(emojiPackCount),
      },
      {
        type: "metric",
        label: "headingEmojiCount",
        value: String(headingEmojiCount),
      },
      { type: "metric", label: "emDashCount", value: String(emDashCount) },
      {
        type: "metric",
        label: "smartTypographyCount",
        value: String(smartTypographyCount),
      },
      {
        type: "metric",
        label: "hasAsciiTree",
        value: hasAsciiTree ? "true" : "false",
      },
      {
        type: "metric",
        label: "hasAnnotatedTree",
        value: hasAnnotatedTree ? "true" : "false",
      },
      {
        type: "metric",
        label: "boldLeadBulletsCount",
        value: String(boldLeadBulletsCount),
      },
      {
        type: "metric",
        label: "hasBoilerplateContribution",
        value: hasBoilerplateContribution ? "true" : "false",
      },
      { type: "metric", label: "badgeCount", value: String(badgeCount) },
      {
        type: "metric",
        label: "smallTableCount",
        value: String(smallTableCount),
      },
      {
        type: "metric",
        label: "placeholderCount",
        value: String(placeholderCount),
      },
      {
        type: "metric",
        label: "notJustXButYCount",
        value: String(notJustXButYCount),
      },
      { type: "metric", label: "buzzwordCount", value: String(buzzwordCount) },
    ];

    if (confidence > PASS_AI_CONFIDENCE) {
      return {
        status: confidence > WARN_AI_CONFIDENCE ? "fail" : "warn",
        summary: `${file} contains AI-related patterns (confidence: ${(confidence * 100).toFixed(1)}%).`,
        evidence: [{ type: "text", label: "file", value: file }, ...metrics],
      };
    }

    return {
      status: "pass",
      summary: `${file} does not contain significant AI-related patterns (confidence: ${((1 - confidence) * 100).toFixed(1)}%).`,
      evidence: [{ type: "text", label: "file", value: file }, ...metrics],
    };
  },
});
