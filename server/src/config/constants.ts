export const PROJECT_STATUSES = ["DRAFT", "IN_PROGRESS", "READY", "EXPORTED"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Ordered migration workflow steps (see CLAUDE.md). */
export const WORKFLOW_STEPS = [
  "UPLOAD",
  "ANALYSIS",
  "MAPPING",
  "METAFIELDS",
  "METAOBJECTS",
  "VALIDATION",
  "PREVIEW",
  "PACKAGE",
] as const;
export type WorkflowStep = (typeof WORKFLOW_STEPS)[number];
