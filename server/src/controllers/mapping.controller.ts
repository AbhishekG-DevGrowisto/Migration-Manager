import type { Request, Response } from "express";
import { FIELD_LEVELS, LEVEL_LABELS, SHOPIFY_FIELDS } from "../mapping/shopifyFields.js";
import { fileParams } from "../schemas/file.schema.js";
import { approveBody, updateColumnBody } from "../schemas/mapping.schema.js";
import * as mapping from "../services/mapping.service.js";

export function fields(_req: Request, res: Response) {
  res.json({ data: { levels: FIELD_LEVELS.map((id) => ({ id, label: LEVEL_LABELS[id] })), fields: SHOPIFY_FIELDS } });
}

export async function get(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await mapping.getMapping(id, fileId) });
}

export async function updateColumn(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await mapping.updateColumn(id, fileId, updateColumnBody.parse(req.body)) });
}

export async function approve(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await mapping.approveSuggestions(id, fileId, approveBody.parse(req.body ?? {})) });
}

export async function reset(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await mapping.resetMapping(id, fileId) });
}

export async function refresh(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await mapping.refreshAnalysis(id, fileId) });
}
