import { z } from "zod";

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

export const ariProgramOverviewSchema = z.object({
  stats: z.object({
    needsReview: z.number(),
    newToday: z.number(),
    reviewedToday: z.number(),
    medianReviewSeconds: z.number(),
    reviewDecisions: z.object({
      medianSeconds: z.number(),
      decisions: z.number(),
    }),
    net: z.number(),
  }),
  weekly: z.object({}), // TODO
  monthly: z.object({}), // TODO
  byStatus: z.array(z.object({})), // TODO
  leaderboard: z.object({}), // TODO
});

// TODO: add ariProgramQueueSchema, ariProgramReviewedSchema
// TODO: add schema related to projects
