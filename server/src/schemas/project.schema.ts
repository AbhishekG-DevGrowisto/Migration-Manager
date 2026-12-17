import { z } from "zod";
import { PROJECT_STATUSES, WORKFLOW_STEPS } from "../config/constants.js";

const name = z.string().trim().min(1, "Name is required").max(100);
const description = z.string().trim().max(1000).nullable();
const sourcePlatform = z.string().trim().max(100).nullable();

export const projectIdParams = z.object({
  // cuid ids only; also guards the id before it is used in a file path
  id: z.string().regex(/^[a-z0-9]{10,40}$/, "Invalid project id"),
});

export const createProjectBody = z.object({
  name,
  description: description.optional(),
  sourcePlatform: sourcePlatform.optional(),
});

export const updateProjectBody = z
  .object({
    name,
    description,
    sourcePlatform,
    status: z.enum(PROJECT_STATUSES),
    currentStep: z.enum(WORKFLOW_STEPS),
    archived: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "No fields to update");

export const listProjectsQuery = z.object({
  search: z.string().trim().optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  archived: z.enum(["true", "false"]).default("false"),
});

export type CreateProjectInput = z.infer<typeof createProjectBody>;
export type UpdateProjectInput = z.infer<typeof updateProjectBody>;
export type ListProjectsQuery = z.infer<typeof listProjectsQuery>;
