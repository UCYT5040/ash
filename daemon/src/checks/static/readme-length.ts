import { defineCheck } from "../types";
import { loadReadme } from "./readme/load";

const SHORT_README_THRESHOLD = 500;
const LONG_README_THRESHOLD = 10000;

export const readmeLengthCheck = defineCheck({
  id: "readme-length",
  title: "README length",
  description: "Checks that the README is long enough.",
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

    if (trimmedLength < SHORT_README_THRESHOLD) {
      return {
        status: "fail",
        summary: `${file} has fewer than ${SHORT_README_THRESHOLD} characters.`,
        evidence: [{ type: "text", label: "file", value: file }],
      };
    } else if (trimmedLength > LONG_README_THRESHOLD) {
      return {
        status: "fail",
        summary: `${file} has more than ${LONG_README_THRESHOLD} characters.`,
        evidence: [{ type: "text", label: "file", value: file }],
      };
    }

    return {
      status: "pass",
      summary: `${file} has an appropriate length of ${trimmedLength} characters.`,
      evidence: [
        { type: "text", label: "file", value: file },
        { type: "metric", label: "chars", value: String(trimmedLength) },
      ],
    };
  },
});
