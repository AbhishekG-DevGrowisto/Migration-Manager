import type { Request, Response } from "express";
import { fileParams } from "../schemas/file.schema.js";
import { entriesQuery, metaobjectParams, updateMetaobjectBody } from "../schemas/metaobject.schema.js";
import * as metaobjects from "../services/metaobject.service.js";

export async function get(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await metaobjects.getMetaobjects(id, fileId) });
}

export async function update(req: Request, res: Response) {
  const { id, fileId, moId } = metaobjectParams.parse(req.params);
  res.json({ data: await metaobjects.updateMetaobject(id, fileId, moId, updateMetaobjectBody.parse(req.body)) });
}

export async function entries(req: Request, res: Response) {
  const { id, fileId, moId } = metaobjectParams.parse(req.params);
  const { offset, limit } = entriesQuery.parse(req.query);
  res.json({ data: await metaobjects.listEntries(id, fileId, moId, offset, limit) });
}

export async function reset(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await metaobjects.resetMetaobjects(id, fileId) });
}
