import type { CheckSeverity } from "@ash/shared";
import { defineCheck, type CheckDefinition } from "../types";

export interface AcpCheckSpec {
  id: string;
  title: string;
  severity: CheckSeverity;
  description: string;
  instructions: string;
}

export const ACP_CHECK_SPECS: readonly AcpCheckSpec[] = [
  {
    id: "ai-use-declared",
    title: "AI use declared",
    severity: "info",
    description:
      "Checks whether AI usage is declared in README, Ari metadata/AI fields, or submission notes, and flags contradictions.",
    instructions:
      "Inspect README, project.ship.meta ('AI use', 'used_ai', 'ai_usage_note', 'Notes for the reviewer'), and updateMessage. Record 'pass' if declared/clarified (or explicitly none with no contradictions), 'warn' if declarations contradict each other (e.g. Ari says none while README credits ChatGPT) or look incomplete.",
  },
  {
    id: "ai-slop",
    title: "AI slop assessment",
    severity: "warning",
    description:
      "Evaluates whether the project appears to be low-effort AI-generated slop warranting deflation or rejection (subjective; human makes final call).",
    instructions:
      "Review source files, architecture, docs, and static check results (like readme-ai and aiDiscountedSeconds). Pass if the project shows genuine maker effort and craft; warn if it looks like generic/low-effort AI slop and explain why (suggest deflation or rejection as appropriate, noting human subjectivity).",
  },
  {
    id: "repeat-project",
    title: "Repeat project check",
    severity: "blocker",
    description:
      "Checks Ari pastProjects (and GitHub profile if accessible) for repeatedly submitting the same kind of project (e.g. static sites or platformers).",
    instructions:
      "Compare this project's title, description, repo, and genre against project.pastProjects. If the maker is repeatedly shipping substantially similar projects (especially near-identical static sites or platformers), fail with concrete links/names; otherwise pass (or warn if borderline).",
  },
  {
    id: "project-works",
    title: "Project functionality estimate",
    severity: "blocker",
    description:
      "Initial ACP estimate of whether the project works and meets per-category shipped/reproducibility requirements (<2 min setup); final verification requires a human reviewer running the demo.",
    instructions:
      "Inspect build/entry files, demo URL/recipe, and any sandboxed run_command checks you can safely execute. Apply per-category shipped & reproducibility rules (setup should take <2 min): login-gated web apps need demo credentials; desktop/downloadable games need >=1 OS build; CLIs need a published package or binary; libraries need a published package + function docs; browser extensions need a store listing or review proof + ZIP/CRX; bots need an invite + test server or a self-host script for external-cost services; mods need Modrinth/CurseForge/Steam/VS Code Marketplace; Docker images must be on a registry; self-hosted apps need ~1-click install or a public demo. Record pass/warn/fail matching your demoExpectation and note clearly that this is an estimate pending human demo testing.",
  },
  {
    id: "paid-work",
    title: "Not Hack Club paid work",
    severity: "blocker",
    description:
      "Checks for evidence that the project is Hack Club paid/employment work (or paid client/contract work) rather than an unpaid personal project.",
    instructions:
      "Specifically check whether this was built as Hack Club paid/employment work (e.g. paid staff/contractor work, internal Hack Club work-for-hire) or third-party paid/client work (client invoices, agency/contract branding, employer copyright, or notes saying the maker was paid to build it). Fail if paid work; pass if it is an unpaid personal project with no indicators found (warn if ambiguous).",
  },
  {
    id: "external-hackathon",
    title: "Not submitted to an external hackathon",
    severity: "blocker",
    description:
      "Checks for evidence that the project was built for or submitted to an external hackathon (e.g. Devpost, MLH) unless explicitly exempted.",
    instructions:
      "Inspect README, repo metadata/links, commit messages, and submission notes for Devpost, MLH, DoraHacks, hackathon badges/submissions, or notes mentioning an external hackathon. Fail if it appears built for/submitted to an external hackathon; pass if no indicators found (warn if ambiguous).",
  },
  {
    id: "school-work",
    title: "Not school coursework",
    severity: "blocker",
    description:
      "Checks for evidence that the project is school homework, coursework, or a graded class assignment.",
    instructions:
      "Look for course codes, teacher/professor names, assignment rubrics, semester labels, or README/notes stating it was built for school/class. Fail if coursework; pass if no indicators found (warn if ambiguous).",
  },
  {
    id: "double-dip-no-new-time",
    title: "Double-dip with no new time",
    severity: "blocker",
    description:
      "Determines whether the submission is double-dipped across programs with no meaningful new time or work.",
    instructions:
      "Ari is Hack Club's review platform, NOT a separate YSWS program. `ship.meta` fields referencing the current program (e.g. 'Phantom project', 'Phantom submission', 'Phantom new work', 'Phantom tracked total') describe THIS submission itself and are NEVER evidence of double-dipping. Only flag a double dip when Ari raises a DOUBLE_DIP / HOURS_REUSE warning, or when `pastProjects` / repo evidence shows the same project or hours were already submitted to a *different* YSWS program or already paid in a prior ship with zero meaningful new work. If there IS new time alongside overlap, warn (do not fail) and specify how much time to deflate.",
  },
  {
    id: "tutorial-originality",
    title: "Beyond tutorial/template",
    severity: "warning",
    description:
      "Checks whether a tutorial- or template-based project was meaningfully customized by the maker.",
    instructions:
      "Check Ari metadata (e.g. 'Phantom tutorial') and repo structure/history for boilerplate starters or step-by-step tutorial clones. Pass if original or substantially customized; warn if it looks barely modified from a tutorial/template.",
  },
  {
    id: "time-quality-assessment",
    title: "Hours vs. quality assessment",
    severity: "info",
    description:
      "Weighs tracked hours (plus commit frequency, non-code time, PHANTOM_FILES, AI-discount signals, and Lapses) against engineering complexity and art/polish.",
    instructions:
      "Consider the whole project rather than raw commit count alone (e.g. 60h across 20 commits is fine if high quality or art-heavy), but default to deflation when in doubt. Enforce the 30% art/asset cap (only core project assets count, capped at 30% of approved hours) and the 1/3 AI-coding heartbeat cap (deflate AI-coding Hackatime time to at most 1/3 unless strong evidence justifies more). If Coding Lapses are present, note clip count, total duration, and URLs and remind the human reviewer to verify on-task time (ACP cannot watch Lapse videos directly). Summarize whether the tracked hours appear fair or recommend a specific deflation amount with justification.",
  },
];

const ACP_CHECK_BY_ID = new Map(ACP_CHECK_SPECS.map((spec) => [spec.id, spec]));

export function getAcpCheckSpec(id: string): AcpCheckSpec | undefined {
  return ACP_CHECK_BY_ID.get(id);
}

export const acpChecks: readonly CheckDefinition[] = ACP_CHECK_SPECS.map((spec) =>
  defineCheck({
    id: spec.id,
    title: spec.title,
    description: spec.description,
    tier: "acp",
    severity: spec.severity,
    run() {
      return {
        status: "skip",
        summary: "ACP check must be fulfilled by an ACP session via MCP record_acp_check.",
      };
    },
  }),
);
