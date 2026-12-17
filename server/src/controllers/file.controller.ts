import type { Request, Response } from "express";
import { HttpError } from "../middleware/errorHandler.js";
import { fileParams, previewQuery, reparseBody } from "../schemas/file.schema.js";
import { projectIdParams } from "../schemas/project.schema.js";
import * as files from "../services/file.service.js";

export async function list(req: Request, res: Response) {
  const { id } = projectIdParams.parse(req.params);
  res.json({ data: await files.listFiles(id) });
}

export async function create(req: Request, res: Response) {
  const { id } = projectIdParams.parse(req.params);
  if (!req.file) throw new HttpError(400, 'No file uploaded. Send it as multipart/form-data with the field name "file".');
  res.status(201).json({ data: await files.registerUpload(id, res.locals.fileId, req.file) });
}

export async function get(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await files.getFile(id, fileId) });
}

export async function preview(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  const { offset, limit } = previewQuery.parse(req.query);
  res.json({ data: await files.previewFile(id, fileId, offset, limit) });
}

export async function reparse(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  const { sheet } = reparseBody.parse(req.body);
  res.json({ data: await files.reparseSheet(id, fileId, sheet) });
}

export async function remove(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  await files.deleteFile(id, fileId);
  res.status(204).end();
}
