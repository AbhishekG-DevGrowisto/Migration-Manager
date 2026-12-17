import { z } from "zod";
import { KEY_RE, NAMESPACE_RE, OWNER_TYPES, RESERVED_NAMESPACE_RE, TYPE_BY_ID } from "../metafields/types.js";
import { DESTINATIONS } from "../metafields/recommend.js";
import { fileParams } from "./file.schema.js";

const id = z.string().regex(/^[a-z0-9]{10,40}$/, "Invalid definition id");

export const definitionParams = fileParams.extend({ defId: id });

export const DEFINITION_STATUSES = ["SUGGESTED", "APPROVED", "EXCLUDED"] as const;

export const updateDefinitionBody = z
  .object({
    ownerType: z.enum(OWNER_TYPES),
    namespace: z
      .string()
      .trim()
      .regex(NAMESPACE_RE, "Namespace must be 3-255 characters: letters, digits, underscore or hyphen")
      .refine((v) => !RESERVED_NAMESPACE_RE.test(v), "This namespace prefix is reserved by Shopify"),
    key: z.string().trim().regex(KEY_RE, "Key must be 2-64 characters: letters, digits, underscore or hyphen"),
    name: z.string().trim().min(1, "Name is required").max(255),
    description: z.string().trim().max(1000).nullable(),
    type: z.string().refine((v) => TYPE_BY_ID.has(v), "Unknown metafield type"),
    status: z.enum(DEFINITION_STATUSES),
    destination: z.enum(DESTINATIONS),
    targetField: z.string().max(100).nullable(),
    config: z.record(z.string().max(50), z.string().max(300)).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "No fields to update");

export const bulkBody = z.object({
  action: z.enum(["approve", "exclude", "restore"]),
  ids: z.array(id).min(1).max(5000),
});

export type UpdateDefinitionInput = z.infer<typeof updateDefinitionBody>;
export type BulkInput = z.infer<typeof bulkBody>;
