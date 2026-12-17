import type { Request, Response } from "express";
import {
  createProjectBody,
  listProjectsQuery,
  projectIdParams,
  updateProjectBody,
} from "../schemas/project.schema.js";
import * as projects from "../services/project.service.js";

export async function list(req: Request, res: Response) {
  const query = listProjectsQuery.parse(req.query);
  res.json({ data: await projects.listProjects(query) });
}

export async function get(req: Request, res: Response) {
  const { id } = projectIdParams.parse(req.params);
  res.json({ data: await projects.getProject(id) });
}

export async function create(req: Request, res: Response) {
  const body = createProjectBody.parse(req.body);
  res.status(201).json({ data: await projects.createProject(body) });
}

export async function update(req: Request, res: Response) {
  const { id } = projectIdParams.parse(req.params);
  const body = updateProjectBody.parse(req.body);
  res.json({ data: await projects.updateProject(id, body) });
}

export async function remove(req: Request, res: Response) {
  const { id } = projectIdParams.parse(req.params);
  await projects.deleteProject(id);
  res.status(204).end();
}
