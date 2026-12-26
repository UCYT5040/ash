import { z } from "zod";
import type {
  AriProgramQueue,
  AriProgramReviewed,
  AriPrograms,
  AriProject,
  AriProjectMakers,
  AriProjectReadme,
  AriProjectTimeline,
} from "@ash/shared";

// --- SvelteKit `__data.json` wire envelopes ----------------------------------

export const svelteKitDataNodeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("data"),
    data: z.union([z.array(z.unknown()), z.number()]),
    uses: z.record(z.unknown()).optional(),
    slash: z.string().optional(),
  }),
  z.object({
    type: z.literal("skip"),
  }),
  z.object({
    type: z.literal("error"),
    error: z.unknown(),
    status: z.number().optional(),
  }),
]);
export type SvelteKitDataNode = z.infer<typeof svelteKitDataNodeSchema>;

export const svelteKitDataEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("data"),
    nodes: z.array(svelteKitDataNodeSchema.nullable()),
  }),
  z.object({
    type: z.literal("redirect"),
    status: z.number().optional(),
    location: z.string(),
  }),
  z.object({
    type: z.literal("error"),
    error: z.unknown(),
    status: z.number().optional(),
  }),
]);
export type SvelteKitDataEnvelope = z.infer<typeof svelteKitDataEnvelopeSchema>;

// --- Ari wire primitives -----------------------------------------------------

const rawStatusSchema = z.enum([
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

const rawTrackSchema = z.enum(["software", "hardware"]);
const rawEvidenceSchema = z.enum(["commits", "elapsed", "devlog"]);
const rawDecisionSchema = z.enum(["approved", "changes", "rejected"]);

const rawCollaboratorSchema = z.object({
  makerId: z.string(),
  name: z.string(),
  slackId: z.string().nullable().optional(),
});

const rawApiErrorSchema = z.object({ error: z.string() });

// --- GET /programs/__data.json (assigned programs list) ----------------------

const rawProgramEntrySchema = z.object({
  name: z.string(),
  id: z.string(),
  color: z.string(),
  iconUrl: z.string().nullable(),
  cardBgUrl: z.string().nullable(),
  pending: z.number(),
  firstWaitingId: z.string().nullable(),
  member: z.boolean(),
});

export const rawAriProgramsSchema = z.object({
  assigned: z.array(rawProgramEntrySchema),
});
export type RawAriPrograms = z.infer<typeof rawAriProgramsSchema>;

export function mapAriPrograms(raw: RawAriPrograms): AriPrograms {
  return raw.assigned.map((entry) => ({
    ...entry,
    iconUrl: entry.iconUrl ?? "",
    cardBgUrl: entry.cardBgUrl ?? "",
  }));
}

export const rawAriUserEnvelopeSchema = z.object({
  user: z
    .object({
      id: z.string(),
    })
    .nullable(),
});

// --- GET /p/[program]/queue/__data.json --------------------------------------

export const rawAriProgramQueueSchema = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      author: z.string(),
      authorSlackId: z.string().nullable(),
      collaborators: z.array(rawCollaboratorSchema).optional(),
      evidenceSeconds: z.number(),
      status: rawStatusSchema,
      track: rawTrackSchema,
      ago: z.string(),
      evidence: rawEvidenceSchema,
      color: z.string(),
      thumb: z.string().nullable(),
      priority: z.boolean(),
      isUpdate: z.boolean(),
      claim: z
        .object({
          mine: z.boolean(),
          byName: z.string(),
        })
        .nullable(),
    }),
  ),
  total: z.number(),
  page: z.number(),
  track: rawTrackSchema.nullable(),
  sort: z.enum(["oldest", "hours"]),
  startId: z.string().nullable(),
  bothTracks: z.boolean(),
});
export type RawAriProgramQueue = z.infer<typeof rawAriProgramQueueSchema>;

export function mapAriProgramQueue(raw: RawAriProgramQueue): AriProgramQueue {
  return raw;
}

// --- GET /p/[program]/reviewed/__data.json -----------------------------------

const rawDecidedStatusSchema = z.enum(["approved", "changes", "rejected", "reverted"]);

export const rawAriProgramReviewedSchema = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      author: z.string(),
      authorSlackId: z.string().nullable(),
      collaborators: z.array(rawCollaboratorSchema).optional(),
      color: z.string(),
      approvedSeconds: z.number(),
      status: rawDecidedStatusSchema,
      track: rawTrackSchema,
      thumb: z.string().nullable(),
      reviewerName: z.string(),
      reviewerColor: z.string(),
      reviewerSlackId: z.string().nullable(),
      when: z.string(),
    }),
  ),
  total: z.number(),
  page: z.number(),
  track: rawTrackSchema.nullable(),
  decisions: z.array(rawDecidedStatusSchema),
  tallies: z.array(
    z.object({
      status: rawDecidedStatusSchema,
      count: z.number(),
    }),
  ),
  bothTracks: z.boolean(),
});
export type RawAriProgramReviewed = z.infer<typeof rawAriProgramReviewedSchema>;

export function mapAriProgramReviewed(raw: RawAriProgramReviewed): AriProgramReviewed {
  return raw;
}

// --- GET /p/[program]/review/[id]/__data.json --------------------------------

const rawAdjustmentsSchema = z.object({
  devlogs: z.record(z.number()).optional(),
  clips: z.record(z.number()).optional(),
  hackatime: z.record(z.number()).optional(),
  program: z.record(z.number()).optional(),
  commits: z.record(z.number()).optional(),
  after: z.record(z.number()).optional(),
});

const rawFieldValueSchema = z.union([
  z.string(),
  z.boolean(),
  z.array(z.string()),
]);

const rawDecisionDraftSchema = z.object({
  note: z.string(),
  audit: z.string(),
  technicalFeatures: z.string(),
  deflationReason: z.string(),
  adjustments: rawAdjustmentsSchema,
  deflateSeconds: z.number().nullable(),
  collaboratorDeflates: z.record(z.number()),
  collaboratorNotes: z.record(z.string()),
  fieldValues: z.record(rawFieldValueSchema),
  checks: z.array(z.boolean()),
  fixChecks: z.array(z.string()),
});

const rawSourceSecondsSchema = z.object({
  hackatime: z.number(),
  journals: z.number(),
  lapse: z.number(),
  program: z.number(),
});

const rawPersonSecondsSchema = rawSourceSecondsSchema.extend({
  total: z.number(),
});

export const rawAriProjectSchema = z.object({
  ship: z.object({
    id: z.string(),
    projectId: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    author: z.string(),
    authorSlackId: z.string().nullable(),
    status: rawStatusSchema,
    ingestVersion: z.number(),
    version: z.number(),
    track: rawTrackSchema,
    repoUrl: z.string(),
    extraRepoUrls: z.array(z.string()),
    demoUrl: z.string().nullable(),
    thumbnailUrl: z.string().nullable(),
    meta: z.record(z.union([z.string(), z.array(z.string())])).nullable(),
    color: z.string(),
    receivedAt: z.string(),
    ago: z.string(),
    priority: z.boolean(),
  }),
  collaborators: z
    .array(
      z.object({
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
        excluded: z.object({ seconds: z.number(), reason: z.string() }).nullable(),
      }),
    )
    .nullable(),
  makers: z.array(
    z.object({
      name: z.string(),
      email: z.string(),
      slackId: z.string().nullable(),
      hackatimeUserId: z.string().nullable(),
    }),
  ),
  authors: z.array(z.object({ email: z.string(), name: z.string() })),
  hackatimeProjects: z.array(
    z.object({ name: z.string(), seconds: z.number().nullable() }),
  ),
  fileHours: z
    .array(
      z.object({
        path: z.string(),
        seconds: z.number(),
        bytes: z.number().nullable(),
        status: z.enum(["head", "history", "none"]),
      }),
    )
    .nullable(),
  pastProjects: z.array(
    z.object({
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
    }),
  ),
  evidence: z.object({
    commits: z.array(
      z.object({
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
      }),
    ),
    clips: z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        when: z.string(),
        lengthSeconds: z.number(),
        note: z.string(),
        url: z.string().nullable(),
        thumbnailUrl: z.string().nullable(),
        makerId: z.string().nullable(),
        makerName: z.string().nullable(),
      }),
    ),
    devlogs: z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        when: z.string(),
        seconds: z.number(),
        text: z.string(),
        hasImage: z.boolean(),
        markdown: z.string(),
        makerId: z.string().nullable(),
        makerName: z.string().nullable(),
      }),
    ),
  }),
  hours: z.object({
    hackatimeSeconds: z.number(),
    devlogSeconds: z.number(),
    lapseSeconds: z.number(),
    afterLastCommitSeconds: z.number(),
    programSeconds: z.number(),
    aiDiscountedSeconds: z.number(),
  }),
  settlementEvidence: z.object({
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
    deductionsSeconds: z.record(z.number()).nullable().optional(),
  }),
  deductionLabel: z.string().nullable(),
  automaticCutNotes: z.array(z.string()),
  rules: z.object({
    hoursJustification: z.boolean(),
    allowDeflation: z.boolean(),
  }),
  update: z.object({ message: z.string() }).nullable(),
  warnings: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      severity: z.enum(["warn", "danger"]),
      title: z.string(),
      what: z.string(),
      action: z.string(),
      matched: z.array(z.object({ key: z.string(), value: z.string() })),
    }),
  ),
  liveChecks: z.unknown().nullable().optional(),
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
  fixes: z.array(
    z.object({
      reviewId: z.string(),
      shipId: z.string(),
      version: z.number(),
      reviewerName: z.string(),
      when: z.string(),
      note: z.string(),
      audit: z.string().nullable(),
    }),
  ),
  snippets: z.array(
    z.object({ id: z.string(), name: z.string(), body: z.string() }),
  ),
  customFields: z.array(
    z.object({
      id: z.string(),
      type: z.enum(["checkbox", "text", "number", "select", "multiselect"]),
      label: z.string(),
      description: z.string().nullable(),
      key: z.string(),
      options: z.array(z.string()),
      required: z.boolean(),
    }),
  ),
  pastReviews: z.array(
    z.object({
      reviewId: z.string(),
      shipId: z.string(),
      version: z.number(),
      decision: rawDecisionSchema,
      reviewerName: z.string(),
      reviewerColor: z.string(),
      reviewerSlackId: z.string().nullable(),
      createdAt: z.string(),
      when: z.string(),
      approvedSeconds: z.number().nullable(),
      note: z.string().nullable(),
      audit: z.string().nullable(),
      collaboratorNotes: z.array(z.object({ name: z.string(), note: z.string() })),
    }),
  ),
  draft: rawDecisionDraftSchema.nullable(),
  recorded: rawDecisionDraftSchema
    .extend({
      reviewId: z.string(),
      decision: rawDecisionSchema,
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
        breakdown: rawSourceSecondsSchema,
        collaborators: z.record(rawPersonSecondsSchema),
      }),
      deductedSeconds: z.number(),
    })
    .nullable(),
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
    holds: z.record(rawDecisionSchema, z.boolean()),
  }),
  reviewGoal: z.object({ weekCount: z.number(), goal: z.number() }),
  nav: z.object({
    index: z.number(),
    total: z.number(),
    inQueue: z.boolean(),
    previousId: z.string().nullable(),
    nextId: z.string().nullable(),
    track: rawTrackSchema.nullable(),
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
  privatePanels: z.record(z.unknown()),
});
export type RawAriProject = z.infer<typeof rawAriProjectSchema>;

export function mapAriProject(raw: RawAriProject): AriProject {
  return {
    ...raw,
    liveChecks: raw.liveChecks ?? null,
  };
}

// --- Review sub-resources (plain JSON endpoints) -----------------------------

export const rawAriProjectTimelineSchema = z.object({
  items: z.array(
    z.object({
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
      changes: z
        .array(z.object({ label: z.string(), from: z.string(), to: z.string() }))
        .optional(),
    }),
  ),
});
export type RawAriProjectTimeline = z.infer<typeof rawAriProjectTimelineSchema>;

export function mapAriProjectTimeline(raw: RawAriProjectTimeline): AriProjectTimeline {
  return raw;
}

export const rawAriProjectMakersSchema = z.object({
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
export type RawAriProjectMakers = z.infer<typeof rawAriProjectMakersSchema>;

export function mapAriProjectMakers(raw: RawAriProjectMakers): AriProjectMakers {
  return raw;
}

export const rawAriProjectReadmeSchema = z.union([
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), html: z.string() }),
    z.object({ ok: z.literal(false), message: z.string() }),
  ]),
  rawApiErrorSchema,
]);
export type RawAriProjectReadme = z.infer<typeof rawAriProjectReadmeSchema>;

export function mapAriProjectReadme(raw: RawAriProjectReadme): AriProjectReadme {
  if ("error" in raw) {
    return { ok: false, message: raw.error };
  }
  return raw;
}
