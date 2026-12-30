import { z } from "zod";
import { fileParams } from "./file.schema.js";

export const issuesQuery = z.object({
  code: z.string().regex(/^[A-Z_]{3,60}$/).optional(),
  level: z.enum(["error", "warning", "info"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const productsQuery = z.object({
  q: z.string().trim().max(200).default(""),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const settingsBody = z
  .object({
    imageBaseUrl: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .transform((v) => (v ? v : null))
      .optional(),
    testMode: z.boolean().optional(),
  })
  .refine((b) => b.imageBaseUrl !== undefined || b.testMode !== undefined, "Send imageBaseUrl or testMode");

export const packageFileParams = fileParams.extend({
  name: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/, "Invalid file name"),
});
