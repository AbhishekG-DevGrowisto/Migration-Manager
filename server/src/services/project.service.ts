import { prisma } from "../config/prisma.js";
import { HttpError } from "../middleware/errorHandler.js";
import type {
  CreateProjectInput,
  ListProjectsQuery,
  UpdateProjectInput,
} from "../schemas/project.schema.js";
import { createProjectStorage, removeProjectStorage } from "./storage.service.js";

async function assertNameAvailable(name: string, excludeId?: string) {
  const active = await prisma.project.findMany({
    where: { archivedAt: null, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    select: { name: true },
  });
  if (active.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, `A project named "${name}" already exists`);
  }
}

export async function listProjects(q: ListProjectsQuery) {
  const projects = await prisma.project.findMany({
    where: {
      archivedAt: q.archived === "true" ? { not: null } : null,
      ...(q.status ? { status: q.status } : {}),
    },
    orderBy: { updatedAt: "desc" },
  });
  const term = q.search?.toLowerCase();
  return term
    ? projects.filter(
        (p) =>
          p.name.toLowerCase().includes(term) ||
          (p.description ?? "").toLowerCase().includes(term) ||
          (p.sourcePlatform ?? "").toLowerCase().includes(term),
      )
    : projects;
}

export async function getProject(id: string) {
  const project = await prisma.project.findUnique({ where: { id } });
  if (!project) throw new HttpError(404, "Project not found");
  return project;
}

export async function createProject(input: CreateProjectInput) {
  await assertNameAvailable(input.name);
  const project = await prisma.project.create({
    data: {
      name: input.name,
      description: input.description || null,
      sourcePlatform: input.sourcePlatform || null,
    },
  });
  try {
    await createProjectStorage(project.id);
  } catch (err) {
    await prisma.project.delete({ where: { id: project.id } });
    throw err;
  }
  return project;
}

export async function updateProject(id: string, input: UpdateProjectInput) {
  const existing = await getProject(id);
  if (input.name !== undefined && input.name.toLowerCase() !== existing.name.toLowerCase()) {
    await assertNameAvailable(input.name, id);
  }
  const { archived, ...rest } = input;
  if (archived === false && existing.archivedAt) {
    await assertNameAvailable(input.name ?? existing.name, id);
  }
  return prisma.project.update({
    where: { id },
    data: {
      ...rest,
      ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }),
    },
  });
}

export async function deleteProject(id: string) {
  await getProject(id);
  // Explicit, not relying on the FK cascade: file rows go with the project.
  await prisma.$transaction([
    prisma.validationRun.deleteMany({ where: { projectId: id } }),
    prisma.importPackage.deleteMany({ where: { projectId: id } }),
    prisma.metaobjectDefinition.deleteMany({ where: { projectId: id } }),
    prisma.metafieldDefinition.deleteMany({ where: { projectId: id } }),
    prisma.fieldMapping.deleteMany({ where: { sourceFile: { projectId: id } } }),
    prisma.sourceFile.deleteMany({ where: { projectId: id } }),
    prisma.project.delete({ where: { id } }),
  ]);
  await removeProjectStorage(id);
}
