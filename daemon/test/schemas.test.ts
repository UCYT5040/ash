import { describe, expect, test } from "bun:test";
import {
  ariProgramQueueSchema,
  ariProgramsSchema,
  ariProjectReadmeSchema,
} from "@ash/shared";
import {
  mapAriProgramQueue,
  mapAriPrograms,
  mapAriProjectReadme,
  rawAriProgramQueueSchema,
  rawAriProgramsSchema,
  rawAriProjectReadmeSchema,
} from "../src/ari/schemas";

describe("ari/schemas", () => {
  test("maps /programs assigned payload and normalizes nullable icon/card URLs to AriPrograms", () => {
    const entry = {
      name: "third.space",
      id: "cmt8u6c4900gr01mslvrg9m8e",
      color: "#33d6a6",
      iconUrl: "https://example.com/icon.png",
      cardBgUrl: null,
      pending: 12,
      firstWaitingId: "ojfzemc4",
      member: true,
    };

    const mapped = mapAriPrograms(rawAriProgramsSchema.parse({ assigned: [entry] }));
    expect(ariProgramsSchema.parse(mapped)).toEqual([
      {
        ...entry,
        cardBgUrl: "",
      },
    ]);
  });

  test("maps queue wire payload to AriProgramQueue", () => {
    const raw = {
      rows: [
        {
          id: "sub_1",
          title: "Cool App",
          author: "Ada",
          authorSlackId: "U123",
          evidenceSeconds: 7200,
          status: "pending" as const,
          track: "software" as const,
          ago: "2h ago",
          evidence: "commits" as const,
          color: "#33d6a6",
          thumb: null,
          priority: false,
          isUpdate: false,
          claim: null,
        },
      ],
      total: 1,
      page: 0,
      track: null,
      sort: "oldest" as const,
      startId: "sub_1",
      bothTracks: false,
    };

    const mapped = mapAriProgramQueue(rawAriProgramQueueSchema.parse(raw));
    expect(ariProgramQueueSchema.parse(mapped)).toEqual(raw);
  });

  test("maps API error object on readme endpoint into discriminated union", () => {
    const parsed = rawAriProjectReadmeSchema.parse({ error: "forbidden" });
    const mapped = mapAriProjectReadme(parsed);
    expect(ariProjectReadmeSchema.parse(mapped)).toEqual({
      ok: false,
      message: "forbidden",
    });
  });

  test("rejects malformed queue payload", () => {
    expect(rawAriProgramQueueSchema.safeParse({ rows: "nope" }).success).toBe(false);
  });
});
