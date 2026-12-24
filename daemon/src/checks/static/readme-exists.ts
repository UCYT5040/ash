import { defineCheck } from "../types";
import { loadReadme } from "./readme/load";

export const readmeExistsCheck = defineCheck({
  id: "readme-exists",
  title: "README present",
  description:
    "Checks that the repository root contains a non-empty README file.",
  tier: "static",
  severity: "blocker",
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
        status: "fail",
        summary: `No README file found at the repository root.`,
        evidence: [{ type: "text", label: "file", value: "README.md" }],
      };
    }

    const { file, content, trimmedLength } = readme;

    if (trimmedLength === 0) {
      return {
        status: "fail",
        summary: `${file} exists but is empty.`,
        evidence: [{ type: "text", label: "file", value: file }],
      };
    }

    return {
      status: "pass",
      summary: `Found ${file}.`,
      evidence: [
        { type: "text", label: "file", value: file },
        { type: "metric", label: "chars", value: String(trimmedLength) },
      ],
    };
  },
});
