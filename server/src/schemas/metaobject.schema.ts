import { z } from "zod";
import { TYPE_BY_ID } from "../metafields/types.js";
import { fileParams } from "./file.schema.js";
import { DEFINITION_STATUSES } from "./metafield.schema.js";

export const metaobjectParams = fileParams.extend({
  moId: z.string().regex(/^[a-z0-9]{10,40}$/, "Invalid metaobject id"),
});

/** Shopify: type 3-255 chars; field keys 2-64 chars. Lowercase letters, digits, underscore, hyphen. */
export const MO_TYPE_RE = /^[a-z0-9_-]{3,255}$/;
export const MO_FIELD_KEY_RE = /^[a-z0-9_-]{2,64}$/;

const field = z.object({
  key: z.string().trim().regex(MO_FIELD_KEY_RE, "Field key must be 2-64 characters: lowercase letters, digits, underscore or hyphen"),
  name: z.string().trim().min(1, "Field name is required").max(255),
  type: z.string().refine((v) => TYPE_BY_ID.has(v), "Unknown field type"),
  from: z.string().max(300).nullable(),
});

export const updateMetaobjectBody = z
  .object({
    type: z.string().trim().regex(MO_TYPE_RE, "Type must be 3-255 characters: lowercase letters, digits, underscore or hyphen"),
    name: z.string().trim().min(1, "Name is required").max(255),
    displayField: z.string().trim().min(1),
    fields: z.array(field).min(1, "A metaobject needs at least one field").max(40),
    status: z.enum(DEFINITION_STATUSES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "No fields to update");

export const entriesQuery = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type UpdateMetaobjectInput = z.infer<typeof updateMetaobjectBody>;
