import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Root of all local data. Overridable (used by tests) via STORAGE_ROOT. */
export const STORAGE_ROOT = process.env.STORAGE_ROOT
  ? path.resolve(process.env.STORAGE_ROOT)
  : path.resolve(here, "../../../storage");

export const DATABASE_FILE = path.join(STORAGE_ROOT, "database", "app.db");
export const PROJECTS_ROOT = path.join(STORAGE_ROOT, "projects");

export const projectDir = (projectId: string) => path.join(PROJECTS_ROOT, projectId);
export const PROJECT_SUBDIRS = ["original", "processed", "exports"] as const;

export const originalDir = (projectId: string) => path.join(projectDir(projectId), "original");
export const processedDir = (projectId: string, fileId: string) =>
  path.join(projectDir(projectId), "processed", fileId);
