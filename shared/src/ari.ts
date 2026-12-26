import { z } from "zod";

export const ariStatusSchema = z.enum([
  "processing",
  "pending",
  "approved",
  "changes",
  "rejected",
  "reverted",
  "withdrawn",
  "secondpass",
  "fraudreview",
]);
export type AriStatus = z.infer<typeof ariStatusSchema>;

export const ariTrackSchema = z.enum(["software", "hardware"]);
export type AriTrack = z.infer<typeof ariTrackSchema>;
export const ariEvidenceSchema = z.enum(["commits", "elapsed", "devlog"]);
export type AriEvidence = z.infer<typeof ariEvidenceSchema>;

// a member's per-program permissions; an org viewer's derived set is drawn from the same values
export const ariProgramPermissionSchema = z.enum([
  "MANAGE_SETTINGS",
  "SECOND_PASS",
  "USE_VMS",
  "VIEW_REVIEWED",
  "VIEW_AUDIT_LOG",
  "VIEW_FRAUD",
  "VIEW_REVIEWERS",
  "MANAGE_REVIEWERS",
  "OVERRIDE_DECISIONS",
]);
export type AriProgramPermission = z.infer<typeof ariProgramPermissionSchema>;

// a reviewer's decision; also the keys of a ship's `state.holds`
const ariDecisionSchema = z.enum(["approved", "changes", "rejected"]);
export type AriDecision = z.infer<typeof ariDecisionSchema>;

// the statuses the reviewed list keeps: a reverted ship was decided, so it stays in history
const ariDecidedStatusSchema = z.enum([
  "approved",
  "changes",
  "rejected",
  "reverted",
]);
export type AriDecidedStatus = z.infer<typeof ariDecidedStatusSchema>;

const ariCollaboratorSchema = z.object({
  makerId: z.string(),
  name: z.string(),
  slackId: z.string().nullable().optional(),
});
export type AriCollaborator = z.infer<typeof ariCollaboratorSchema>;

// shared by the dashboard charts and the leaderboard
const ariReviewerCountSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  slackId: z.string().nullable(),
  count: z.number(),
});
export type AriReviewerCount = z.infer<typeof ariReviewerCountSchema>;

// one bar of the weekly/monthly activity chart: `tick` is the axis label and `date` the tooltip
const ariTrendBucketSchema = z.object({
  tick: z.string(),
  date: z.string(),
  count: z.number(),
  reviewers: z.array(ariReviewerCountSchema),
});
export type AriTrendBucket = z.infer<typeof ariTrendBucketSchema>;

// the JSON sub-resource endpoints answer this shape when they refuse a request
export const ariApiErrorSchema = z.object({ error: z.string() });
export type AriApiError = z.infer<typeof ariApiErrorSchema>;

export const ariProgramsSchema = z.array(
  z.object({
    name: z.string(),
    id: z.string(),
    color: z.string(),
    iconUrl: z.string(),
    cardBgUrl: z.string(),
    pending: z.number(), // number of projects pending
    firstWaitingId: z.string().nullable(),
    member: z.boolean(), // always true for our purposes
  }),
);
export type AriPrograms = z.infer<typeof ariProgramsSchema>;

// the program shell every page under /p/[program] extends: identity, the viewer's
// permissions, the settings the review UI keys off, and the program switcher
export const ariProgramLayoutSchema = z.object({
  program: z.string(), // display name
  programId: z.string(),
  permissions: z.array(ariProgramPermissionSchema),
  isPoc: z.boolean(),
  orgWide: z.boolean(), // reached through VIEW_ALL_PROGRAMS, not a membership
  meta: z.object({
    color: z.string(),
    iconUrl: z.string(),
    cardBgUrl: z.string(),
    accepts: z.array(ariEvidenceSchema),
    locked: z.boolean(), // the program is not ACTIVE
    allowVms: z.boolean(),
    secondPass: z.boolean(),
    secondPassOrganizerBypass: z.boolean(),
    excludeOwnProjects: z.boolean(),
    allowDeflation: z.boolean(),
    hoursJustification: z.boolean(),
    reauthRequired: z.boolean(),
    reauthTtlMinutes: z.number(),
    reviewGoal: z.number(),
  }),
  pending: z.number(),
  secondPassPending: z.number(),
  // nav tabs contributed by the private module; empty without it
  privateTabs: z.unknown(),
  assignedPrograms: z.array(
    z.object({
      name: z.string(),
      id: z.string(),
      color: z.string(),
      iconUrl: z.string(),
      cardBgUrl: z.string(),
      pending: z.number(),
    }),
  ),
});
export type AriProgramLayout = z.infer<typeof ariProgramLayoutSchema>;

export const ariProgramOverviewSchema = z.object({
  stats: z.object({
    needsReview: z.number(),
    newToday: z.number(),
    reviewedToday: z.number(),
    // null when no review landed inside the 30-day window
    medianReviewSeconds: z.number().nullable(),
    reviewDecisions: z.object({
      medianSeconds: z.number().nullable(),
      decisions: z.number(),
    }),
    net: z.number(),
  }),
  weekly: z.array(ariTrendBucketSchema), // last 7 days of the 30-day window
  monthly: z.array(ariTrendBucketSchema), // one bucket per day, 30 long
  byStatus: z.array(
    z.object({
      // only the four open/terminal states the dashboard tallies
      status: z.enum(["approved", "changes", "rejected", "pending"]),
      count: z.number(),
    }),
  ),
  leaderboard: z.array(ariReviewerCountSchema), // top 10 reviewers this month
});
export type AriProgramOverview = z.infer<typeof ariProgramOverviewSchema>;

// a queue or reviewed row: the shared submission row plus the page's own extras
const ariSubmissionRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  authorSlackId: z.string().nullable(),
  collaborators: z.array(ariCollaboratorSchema).optional(),
  evidenceSeconds: z.number(),
  status: ariStatusSchema,
  track: ariTrackSchema,
  ago: z.string(),
  evidence: ariEvidenceSchema,
  color: z.string(),
  thumb: z.string().nullable(),
  priority: z.boolean(),
});
export type AriSubmissionRow = z.infer<typeof ariSubmissionRowSchema>;

export const ariProgramQueueSchema = z.object({
  rows: z.array(
    ariSubmissionRowSchema.extend({
      isUpdate: z.boolean(),
      // null when no live claim holds the ship; `byName` is the other reviewer
      claim: z
        .object({
          mine: z.boolean(),
          byName: z.string(),
        })
        .nullable(),
    }),
  ),
  total: z.number(),
  page: z.number(), // zero-based; ?page is one-based
  track: ariTrackSchema.nullable(),
  sort: z.enum(["oldest", "hours"]),
  startId: z.string().nullable(), // first ship this reviewer may open
  bothTracks: z.boolean(),
});
export type AriProgramQueue = z.infer<typeof ariProgramQueueSchema>;

const ariReviewedRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  authorSlackId: z.string().nullable(),
  collaborators: z.array(ariCollaboratorSchema).optional(),
  color: z.string(),
  approvedSeconds: z.number(),
  status: ariDecidedStatusSchema,
  track: ariTrackSchema,
  thumb: z.string().nullable(),
  reviewerName: z.string(),
  reviewerColor: z.string(),
  reviewerSlackId: z.string().nullable(),
  when: z.string(),
});
export type AriReviewedRow = z.infer<typeof ariReviewedRowSchema>;

export const ariProgramReviewedSchema = z.object({
  rows: z.array(ariReviewedRowSchema),
  total: z.number(),
  page: z.number(),
  track: ariTrackSchema.nullable(),
  decisions: z.array(ariDecidedStatusSchema), // active decision filters
  tallies: z.array(
    z.object({
      status: ariDecidedStatusSchema,
      count: z.number(),
    }),
  ),
  bothTracks: z.boolean(),
});
export type AriProgramReviewed = z.infer<typeof ariProgramReviewedSchema>;

// GET /p/[program]/search?q= : ships and roster members matching the query
export const ariProgramSearchSchema = z.object({
  subs: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      author: z.string(),
      detail: z.string().nullable(), // why it matched: a link or a person
      slackId: z.string().nullable(),
      color: z.string(),
      evidenceSeconds: z.number(),
      href: z.string(),
    }),
  ),
  people: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      color: z.string(),
      slackId: z.string().nullable(),
      href: z.string(),
    }),
  ),
});
export type AriProgramSearch = z.infer<typeof ariProgramSearchSchema>;

// --- project (submission) detail: the review screen ---------------------------

const ariReviewShipSchema = z.object({
  id: z.string(),
  projectId: z.string(), // the program's external project id
  title: z.string(),
  description: z.string().nullable(),
  author: z.string(),
  authorSlackId: z.string().nullable(),
  status: ariStatusSchema,
  ingestVersion: z.number(),
  version: z.number(), // counts separate ships of the same project
  track: ariTrackSchema,
  repoUrl: z.string(),
  extraRepoUrls: z.array(z.string()),
  demoUrl: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  meta: z.record(z.union([z.string(), z.array(z.string())])).nullable(),
  color: z.string(),
  receivedAt: z.string(),
  ago: z.string(),
  priority: z.boolean(),
});
export type AriReviewShip = z.infer<typeof ariReviewShipSchema>;

const ariReviewCollaboratorSchema = z.object({
  makerId: z.string(),
  name: z.string(),
  slackId: z.string().nullable(),
  hackatimeUserId: z.string().nullable(),
  hackatimeSeconds: z.number(),
  devlogSeconds: z.number(),
  lapseSeconds: z.number(),
  afterLastCommitSeconds: z.number(),
  programSeconds: z.number(),
  projects: z.array(z.object({ name: z.string(), seconds: z.number() })),
  // a check that says their time counts for nothing: they stay on the ship but not in the rail
  excluded: z.object({ seconds: z.number(), reason: z.string() }).nullable(),
});
export type AriReviewCollaborator = z.infer<typeof ariReviewCollaboratorSchema>;

const ariReviewMakerSchema = z.object({
  name: z.string(),
  email: z.string(),
  slackId: z.string().nullable(),
  hackatimeUserId: z.string().nullable(),
});
export type AriReviewMaker = z.infer<typeof ariReviewMakerSchema>;

const ariFileHourSchema = z.object({
  path: z.string(),
  seconds: z.number(),
  bytes: z.number().nullable(),
  status: z.enum(["head", "history", "none"]),
});
export type AriFileHour = z.infer<typeof ariFileHourSchema>;

// a maker's earlier approved ship, shown for context
const ariPastProjectSchema = z.object({
  recordUrl: z.string(),
  email: z.string(),
  makerName: z.string().nullable(),
  programs: z.array(z.string()),
  codeUrl: z.string(),
  playableUrl: z.string(),
  description: z.string(),
  screenshotUrl: z.string(),
  hackatimeProjects: z.array(z.string()),
  creditedSeconds: z.number(),
  approvedAt: z.string().nullable(),
});
export type AriPastProject = z.infer<typeof ariPastProjectSchema>;

const ariCommitRowSchema = z.object({
  id: z.string(),
  hash: z.string(),
  message: z.string(),
  committedAt: z.string(),
  when: z.string(),
  additions: z.number(),
  deletions: z.number(),
  codingSeconds: z.number(),
  htSeen: z.boolean(),
  makerId: z.string().nullable(),
  people: z.array(
    z.object({
      label: z.string(),
      slackId: z.string().nullable(),
      matched: z.boolean(),
    }),
  ),
});
export type AriCommitRow = z.infer<typeof ariCommitRowSchema>;

const ariClipRowSchema = z.object({
  id: z.string(),
  at: z.string(),
  when: z.string(),
  lengthSeconds: z.number(),
  note: z.string(),
  url: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  makerId: z.string().nullable(),
  makerName: z.string().nullable(),
});
export type AriClipRow = z.infer<typeof ariClipRowSchema>;

const ariDevlogRowSchema = z.object({
  id: z.string(),
  at: z.string(),
  when: z.string(),
  seconds: z.number(),
  text: z.string(),
  hasImage: z.boolean(),
  markdown: z.string(),
  makerId: z.string().nullable(),
  makerName: z.string().nullable(),
});
export type AriDevlogRow = z.infer<typeof ariDevlogRowSchema>;

const ariShipHoursSchema = z.object({
  hackatimeSeconds: z.number(),
  devlogSeconds: z.number(),
  lapseSeconds: z.number(),
  afterLastCommitSeconds: z.number(),
  programSeconds: z.number(),
  aiDiscountedSeconds: z.number(),
});
export type AriShipHours = z.infer<typeof ariShipHoursSchema>;

const ariSourceSecondsSchema = z.object({
  hackatime: z.number(),
  journals: z.number(),
  lapse: z.number(),
  program: z.number(),
});
export type AriSourceSeconds = z.infer<typeof ariSourceSecondsSchema>;

const ariPersonSecondsSchema = ariSourceSecondsSchema.extend({
  total: z.number(),
});
export type AriPersonSeconds = z.infer<typeof ariPersonSecondsSchema>;

// the settlement engine's input, passed to previewSettlement as-is
const ariSettlementEvidenceSchema = z.object({
  commits: z.array(
    z.object({
      id: z.string(),
      codingSeconds: z.number(),
      makerId: z.string().nullable().optional(),
    }),
  ),
  devlogs: z.array(
    z.object({
      id: z.string(),
      seconds: z.number(),
      makerId: z.string().nullable().optional(),
    }),
  ),
  clips: z.array(
    z.object({
      id: z.string(),
      lengthSeconds: z.number(),
      makerId: z.string().nullable().optional(),
    }),
  ),
  ship: z.object({
    hackatimeSeconds: z.number(),
    afterLastCommitSeconds: z.number(),
    programSeconds: z.number(),
  }),
  collaborators: z.array(
    z.object({
      makerId: z.string(),
      hackatimeSeconds: z.number(),
      afterLastCommitSeconds: z.number(),
      programSeconds: z.number(),
    }),
  ),
  // fixed cuts decided outside the review, keyed by makerId
  deductionsSeconds: z.record(z.number()).nullable().optional(),
});
export type AriSettlementEvidence = z.infer<typeof ariSettlementEvidenceSchema>;

const ariReviewWarningSchema = z.object({
  id: z.string(),
  kind: z.string(),
  severity: z.enum(["warn", "danger"]),
  title: z.string(),
  what: z.string(),
  action: z.string(),
  matched: z.array(z.object({ key: z.string(), value: z.string() })),
});
export type AriReviewWarning = z.infer<typeof ariReviewWarningSchema>;

const ariFixTargetSchema = z.object({
  reviewId: z.string(),
  shipId: z.string(),
  version: z.number(),
  reviewerName: z.string(),
  when: z.string(),
  note: z.string(),
  audit: z.string().nullable(),
});
export type AriFixTarget = z.infer<typeof ariFixTargetSchema>;

const ariReviewFieldDefinitionSchema = z.object({
  id: z.string(),
  type: z.enum(["checkbox", "text", "number", "select", "multiselect"]),
  label: z.string(),
  description: z.string().nullable(),
  key: z.string(),
  options: z.array(z.string()),
  required: z.boolean(),
});
export type AriReviewFieldDefinition = z.infer<typeof ariReviewFieldDefinitionSchema>;

const ariPastReviewSchema = z.object({
  reviewId: z.string(),
  shipId: z.string(),
  version: z.number(),
  decision: ariDecisionSchema,
  reviewerName: z.string(),
  reviewerColor: z.string(),
  reviewerSlackId: z.string().nullable(),
  createdAt: z.string(),
  when: z.string(),
  // null without VIEW_REVIEWED
  approvedSeconds: z.number().nullable(),
  note: z.string().nullable(),
  audit: z.string().nullable(),
  collaboratorNotes: z.array(z.object({ name: z.string(), note: z.string() })),
});
export type AriPastReview = z.infer<typeof ariPastReviewSchema>;

const ariAdjustmentsSchema = z.object({
  devlogs: z.record(z.number()).optional(),
  clips: z.record(z.number()).optional(),
  hackatime: z.record(z.number()).optional(),
  program: z.record(z.number()).optional(),
  commits: z.record(z.number()).optional(),
  after: z.record(z.number()).optional(),
});
export type AriAdjustments = z.infer<typeof ariAdjustmentsSchema>;

const ariFieldValueSchema = z.union([
  z.string(),
  z.boolean(),
  z.array(z.string()),
]);
export type AriFieldValue = z.infer<typeof ariFieldValueSchema>;

// the unsaved review form state; also the request body POST review/[id]/draft accepts
export const ariDecisionDraftSchema = z.object({
  note: z.string(),
  audit: z.string(),
  technicalFeatures: z.string(),
  deflationReason: z.string(),
  adjustments: ariAdjustmentsSchema,
  deflateSeconds: z.number().nullable(),
  collaboratorDeflates: z.record(z.number()),
  collaboratorNotes: z.record(z.string()),
  fieldValues: z.record(ariFieldValueSchema),
  checks: z.array(z.boolean()),
  fixChecks: z.array(z.string()),
});
export type AriDecisionDraft = z.infer<typeof ariDecisionDraftSchema>;

// what the review rail shows for a decided ship
const ariRecordedDecisionSchema = ariDecisionDraftSchema.extend({
  reviewId: z.string(),
  decision: ariDecisionSchema,
  settlementVersion: z.number(),
  timeModel: z.enum(["seconds", "legacyMinutes"]),
  madeByViewer: z.boolean(),
  reviewerName: z.string(),
  earlierInputs: z
    .object({
      timeEvidence: z.string(),
      supportingEvidence: z.string(),
      hoursReasoning: z.string(),
      additionalJustification: z.string(),
    })
    .nullable(),
  decidedAt: z.string(),
  when: z.string(),
  approvedSeconds: z.number(),
  reported: z.object({
    approvedSeconds: z.number(),
    breakdown: ariSourceSecondsSchema,
    collaborators: z.record(ariPersonSecondsSchema),
  }),
  deductedSeconds: z.number(),
});
export type AriRecordedDecision = z.infer<typeof ariRecordedDecisionSchema>;

// the review screen's full page payload
export const ariProjectSchema = z.object({
  ship: ariReviewShipSchema,
  collaborators: z.array(ariReviewCollaboratorSchema).nullable(),
  makers: z.array(ariReviewMakerSchema),
  authors: z.array(z.object({ email: z.string(), name: z.string() })),
  // seconds is null when the ship links several projects and no per-project split is known
  hackatimeProjects: z.array(
    z.object({ name: z.string(), seconds: z.number().nullable() }),
  ),
  fileHours: z.array(ariFileHourSchema).nullable(), // null until a capture recorded per-file time
  pastProjects: z.array(ariPastProjectSchema),
  evidence: z.object({
    commits: z.array(ariCommitRowSchema),
    clips: z.array(ariClipRowSchema),
    devlogs: z.array(ariDevlogRowSchema),
  }),
  hours: ariShipHoursSchema,
  settlementEvidence: ariSettlementEvidenceSchema,
  deductionLabel: z.string().nullable(),
  automaticCutNotes: z.array(z.string()),
  rules: z.object({
    hoursJustification: z.boolean(),
    allowDeflation: z.boolean(),
  }),
  update: z.object({ message: z.string() }).nullable(),
  warnings: z.array(ariReviewWarningSchema),
  // a promise on the page, resolved after first paint; opaque here
  liveChecks: z.unknown().nullable(),
  snapshot: z.object({
    version: z.number(),
    synced: z.boolean(),
    syncedAgo: z.string().nullable(),
    issue: z
      .object({
        when: z.string(),
        notes: z.array(z.string()),
        error: z.string().nullable(),
        exhausted: z.boolean(),
      })
      .nullable(),
  }),
  checklist: z.array(z.object({ label: z.string() })),
  fixes: z.array(ariFixTargetSchema),
  snippets: z.array(
    z.object({ id: z.string(), name: z.string(), body: z.string() }),
  ),
  customFields: z.array(ariReviewFieldDefinitionSchema),
  pastReviews: z.array(ariPastReviewSchema),
  draft: ariDecisionDraftSchema.nullable(),
  recorded: ariRecordedDecisionSchema.nullable(),
  lock: z.object({
    claimable: z.boolean(),
    mine: z.boolean(),
    readOnly: z.boolean(),
    byName: z.string().nullable(),
  }),
  viewer: z.object({
    canReview: z.boolean(),
    canSecondPass: z.boolean(),
    canOverride: z.boolean(),
    canUseVms: z.boolean(),
    canViewReviewed: z.boolean(),
    operatesProgram: z.boolean(),
    isPoc: z.boolean(),
  }),
  state: z.object({
    decided: z.boolean(),
    closed: z.boolean(),
    secondPass: z.boolean(),
    heldByViewer: z.boolean(),
    canEditHeld: z.boolean(),
    canRevert: z.boolean(),
    canManageVm: z.boolean(),
    canLaunchVm: z.boolean(),
    holds: z.record(ariDecisionSchema, z.boolean()),
  }),
  reviewGoal: z.object({ weekCount: z.number(), goal: z.number() }),
  nav: z.object({
    index: z.number(),
    total: z.number(),
    inQueue: z.boolean(),
    previousId: z.string().nullable(),
    nextId: z.string().nullable(),
    track: ariTrackSchema.nullable(),
  }),
  vmEnabled: z.boolean(),
  vm: z
    .object({
      vmid: z.number(),
      type: z.string(),
      name: z.string(),
      guacUrl: z.string(),
      rdpUri: z.string().nullable(),
      rdpPassword: z.string().nullable(),
      ago: z.string(),
    })
    .nullable(),
  // keyed by the private review tile it feeds; empty without the private module
  privatePanels: z.record(z.unknown()),
});
export type AriProject = z.infer<typeof ariProjectSchema>;

// --- review sub-resources (fetched after the review screen loads) -------------

// GET review/[id]/timeline
const ariTimelineItemSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "submitted",
    "opened",
    "closed",
    "approved",
    "changes",
    "rejected",
    "reverted",
    "vmLaunch",
    "vmStop",
    "vmReap",
    "priority",
    "edit",
  ]),
  iso: z.string(),
  ago: z.string(),
  whenLabel: z.string(),
  who: z
    .object({
      name: z.string(),
      color: z.string(),
      slackId: z.string().nullable(),
    })
    .nullable(),
  detail: z.string(),
  // only on `edit` rows
  changes: z
    .array(z.object({ label: z.string(), from: z.string(), to: z.string() }))
    .optional(),
});
export type AriTimelineItem = z.infer<typeof ariTimelineItemSchema>;

export const ariProjectTimelineSchema = z.object({
  items: z.array(ariTimelineItemSchema),
});
export type AriProjectTimeline = z.infer<typeof ariProjectTimelineSchema>;

// GET review/[id]/maker
export const ariProjectMakersSchema = z.object({
  makers: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      slackId: z.string().nullable(),
      hackatimeUserId: z.string().nullable(),
      slackUsername: z.string().nullable(),
      slackDisplayName: z.string().nullable(),
    }),
  ),
});
export type AriProjectMakers = z.infer<typeof ariProjectMakersSchema>;

// GET review/[id]/readme
export const ariProjectReadmeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), html: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);
export type AriProjectReadme = z.infer<typeof ariProjectReadmeSchema>;

// GET review/[id]/filesource?path=
export const ariProjectFileSourceSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), content: z.string(), truncated: z.boolean() }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);
export type AriProjectFileSource = z.infer<typeof ariProjectFileSourceSchema>;

// POST review/[id]/draft : body is ariDecisionDraftSchema
export const ariProjectDraftSchema = z.union([
  z.object({ ok: z.literal(true) }),
  ariApiErrorSchema,
]);
export type AriProjectDraft = z.infer<typeof ariProjectDraftSchema>;

/**
 * Returns Ari's prefilled deflation reason (draft reason first, otherwise joined
 * automatic cut notes from Fraud Squad or automatic 1/3 AI-coding discounting).
 */
export function getAriPrefilledDeflationReason(
  project: Pick<AriProject, "draft" | "automaticCutNotes">,
): string {
  const draftReason = project.draft?.deflationReason?.trim();
  if (draftReason) return draftReason;
  if (project.automaticCutNotes.length > 0) {
    return project.automaticCutNotes
      .map((n) => n.trim())
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * True when Ari has already applied automatic deflation (AI-coding 1/3 discount
 * or Fraud Squad deduction / automatic cut notes).
 */
export function hasAriAutomaticDeflation(
  project: Pick<AriProject, "automaticCutNotes" | "hours" | "settlementEvidence">,
): boolean {
  if (project.automaticCutNotes.length > 0) return true;
  if (project.hours.aiDiscountedSeconds > 0) return true;
  return Object.values(project.settlementEvidence?.deductionsSeconds ?? {}).some((s) => s > 0);
}
