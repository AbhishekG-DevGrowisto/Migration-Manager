import { z } from "zod";
import { projectIdParams } from "./project.schema.js";

export const fileParams = projectIdParams.extend({
  fileId: z.string().regex(/^[a-z0-9]{10,40}$/, "Invalid file id"),
});

export const previewQuery = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const reparseBody = z.object({
  sheet: z.string().trim().min(1, "Sheet name is required"),
});

export const MB = 1024 * 1024;

/** Hard upload cap (MAX_UPLOAD_MB overrides the 200 MB default; tests use a small value). */
export const MAX_UPLOAD_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 200) * MB;

/**
 * Per-format caps. CSV is streamed to disk row by row, so it gets the full cap;
 * JSON and Excel must be fully loaded into memory to parse, so they get less.
 */
export function maxBytesFor(format: "csv" | "xlsx" | "json") {
  if (format === "csv") return MAX_UPLOAD_BYTES;
  return format === "json" ? MAX_UPLOAD_BYTES / 2 : MAX_UPLOAD_BYTES / 4;
}
