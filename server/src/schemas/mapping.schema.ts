import { z } from "zod";
import { FIELD_BY_ID, TARGET_TYPES } from "../mapping/shopifyFields.js";

export const updateColumnBody = z
  .object({
    column: z.string().min(1).max(300),
    targetType: z.enum(TARGET_TYPES),
    targetField: z.string().max(100).nullish(),
    config: z.record(z.string().max(100), z.string().max(300)).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.targetType === "shopify") {
      if (!v.targetField || !FIELD_BY_ID.has(v.targetField)) {
        ctx.addIssue({ code: "custom", path: ["targetField"], message: "Choose a valid Shopify field" });
      }
    } else if (v.targetField) {
      ctx.addIssue({ code: "custom", path: ["targetField"], message: "targetField is only allowed when targetType is shopify" });
    }
  });

export const approveBody = z.object({
  /** limit to these columns; default: every suggestion that meets minConfidence */
  columns: z.array(z.string().max(300)).max(1000).optional(),
  minConfidence: z.enum(["high", "medium", "low"]).default("high"),
});

export type UpdateColumnInput = z.infer<typeof updateColumnBody>;
export type ApproveInput = z.infer<typeof approveBody>;
