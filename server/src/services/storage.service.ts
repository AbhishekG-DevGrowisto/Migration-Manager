import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT_SUBDIRS, projectDir } from "../config/paths.js";

/** Creates the isolated folder tree for one project. */
export async function createProjectStorage(projectId: string): Promise<void> {
  for (const sub of PROJECT_SUBDIRS) {
    await fs.mkdir(path.join(projectDir(projectId), sub), { recursive: true });
  }
}

export async function removeProjectStorage(projectId: string): Promise<void> {
  await fs.rm(projectDir(projectId), { recursive: true, force: true });
}
