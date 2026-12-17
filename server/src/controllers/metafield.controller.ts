import type { Request, Response } from "express";
import { ATTRIBUTE_FIELDS, FIELD_LEVELS, LEVEL_LABELS } from "../mapping/shopifyFields.js";
import { DEFAULT_NAMESPACE, METAFIELD_TYPES, OWNER_TYPES } from "../metafields/types.js";
import { fileParams } from "../schemas/file.schema.js";
import { bulkBody, definitionParams, updateDefinitionBody } from "../schemas/metafield.schema.js";
import * as metafields from "../services/metafield.service.js";

export function types(_req: Request, res: Response) {
  res.json({
    data: {
      types: METAFIELD_TYPES, ownerTypes: OWNER_TYPES, defaultNamespace: DEFAULT_NAMESPACE,
      // standard product-admin fields one attribute may feed
      fields: ATTRIBUTE_FIELDS, levels: FIELD_LEVELS.map((id) => ({ id, label: LEVEL_LABELS[id] })),
    },
  });
}

export async function get(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await metafields.getMetafields(id, fileId) });
}

export async function update(req: Request, res: Response) {
  const { id, fileId, defId } = definitionParams.parse(req.params);
  res.json({ data: await metafields.updateDefinition(id, fileId, defId, updateDefinitionBody.parse(req.body)) });
}

export async function bulk(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await metafields.bulkUpdate(id, fileId, bulkBody.parse(req.body)) });
}

export async function reset(req: Request, res: Response) {
  const { id, fileId } = fileParams.parse(req.params);
  res.json({ data: await metafields.resetMetafields(id, fileId) });
}
