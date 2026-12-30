import type { Request, Response } from "express";
import { fileParams } from "../schemas/file.schema.js";
import { issuesQuery, packageFileParams, productsQuery, settingsBody } from "../schemas/package.schema.js";
import { getSettings, previewProducts, setImageBaseUrl, setTestMode } from "../services/build.service.js";
import { generatePackage, getPackage, packageFilePath, streamZip } from "../services/package.service.js";
import { getValidation, listIssues, runValidation } from "../services/validation.service.js";

export async function validation(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await getValidation(id, fileId) });
}

export async function validate(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await runValidation(id, fileId) });
}

export async function issues(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  const { code, level, offset, limit } = issuesQuery.parse(req.query);
  res.json({ data: await listIssues(id, fileId, { code, level }, offset, limit) });
}

export async function settings(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  const body = settingsBody.parse(req.body);
  if (body.imageBaseUrl !== undefined) await setImageBaseUrl(id, fileId, body.imageBaseUrl);
  if (body.testMode !== undefined) await setTestMode(id, fileId, body.testMode);
  res.json({ data: await getSettings(id, fileId) });
}

export async function products(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  const { q, offset, limit } = productsQuery.parse(req.query);
  res.json({ data: await previewProducts(id, fileId, offset, limit, q) });
}

export async function packageInfo(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await getPackage(id, fileId) });
}

export async function generate(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.status(201).json({ data: await generatePackage(id, fileId) });
}

export async function download(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="shopify-import-package.zip"');
  await streamZip(id, fileId, res);
}

export async function downloadFile(req: Request, res: Response) {
  const { id, fileId, name } = packageFileParams.parse(req.params);
  res.download(await packageFilePath(id, fileId, name), name);
}
