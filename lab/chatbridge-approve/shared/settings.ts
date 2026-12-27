import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { jobTerms, type JobTerms } from "./approval";

/** 10 minutes: owner, Q676. Not at night: Q681. */
export const DEFAULT_TERMS: JobTerms = { waitMs: 10 * 60_000, anyHour: false, validMs: 24 * 60 * 60_000 };

/** What a new "send when done" card starts with. He can change each on the card. */
export const sendSettings = defineSettings({
  id: "sends",
  scope: "host",
  version: 1,
  schema: z.object({
    waitMs: jobTerms.shape.waitMs.default(DEFAULT_TERMS.waitMs),
    anyHour: jobTerms.shape.anyHour.default(DEFAULT_TERMS.anyHour),
    validMs: jobTerms.shape.validMs.default(DEFAULT_TERMS.validMs),
  }),
});
