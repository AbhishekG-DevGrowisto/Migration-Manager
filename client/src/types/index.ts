export const PROJECT_STATUSES = ['DRAFT', 'IN_PROGRESS', 'READY', 'EXPORTED'] as const
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

export const statusLabels: Record<ProjectStatus, string> = {
  DRAFT: 'Draft',
  IN_PROGRESS: 'In progress',
  READY: 'Ready',
  EXPORTED: 'Exported',
}

export const WORKFLOW_STEPS = [
  { key: 'UPLOAD', label: 'File Upload', phase: 2 },
  { key: 'ANALYSIS', label: 'Data Analysis', phase: 3 },
  { key: 'MAPPING', label: 'Product Field Mapping', phase: 3 },
  { key: 'METAFIELDS', label: 'Metafield Definitions', phase: 4 },
  { key: 'METAOBJECTS', label: 'Metaobject Mapping', phase: 5 },
  { key: 'VALIDATION', label: 'Data Validation', phase: 6 },
  { key: 'PREVIEW', label: 'Import Preview', phase: 7 },
  { key: 'PACKAGE', label: 'Import Package', phase: 7 },
] as const
export type WorkflowStepKey = (typeof WORKFLOW_STEPS)[number]['key']

export interface Project {
  id: string
  name: string
  description: string | null
  sourcePlatform: string | null
  status: ProjectStatus
  currentStep: WorkflowStepKey
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface DashboardStats {
  total: number
  archived: number
  byStatus: Record<ProjectStatus, number>
  recent: Project[]
}

export interface SourceFile {
  id: string
  projectId: string
  originalName: string
  format: 'csv' | 'xlsx' | 'json'
  size: number
  sha256: string
  status: 'PARSED' | 'FAILED'
  parseError: string | null
  rowCount: number
  columns: string[]
  sheets: string[] | null
  selectedSheet: string | null
  warnings: string[]
  createdAt: string
}

export interface FilePreview {
  columns: string[]
  rows: Record<string, unknown>[]
  offset: number
  limit: number
  total: number
}

export type TargetType = 'shopify' | 'metafield' | 'ignore' | 'unassigned'
export type Confidence = 'high' | 'medium' | 'low'

export interface ShopifyField {
  id: string
  label: string
  level: string
  valueType: string
  description: string
  multi?: boolean
  required?: boolean
}
export interface FieldCatalog {
  levels: { id: string; label: string }[]
  fields: ShopifyField[]
}

export interface ColumnMapping {
  targetType: TargetType
  targetField: string | null
  config: Record<string, string> | null
  confidence: Confidence
  reason: string
  status: 'SUGGESTED' | 'APPROVED'
}

export interface MappingColumn {
  name: string
  nonEmpty: number
  fillRate: number
  distinct: number
  distinctExact: boolean
  unique: boolean
  type: string
  typeShare: number
  samples: string[]
  topValues: { value: string; count: number }[] | null
  mapping: ColumnMapping
}

export interface MappingIssue {
  level: 'error' | 'warning' | 'info'
  code: string
  message: string
  columns?: string[]
}

export interface DatasetProfile {
  platform: 'magento' | 'shopify' | 'woocommerce' | 'unknown'
  platformEvidence: string[]
  rowCount: number
  columnCount: number
  keyColumn: { column: string; field: string; repeatRate: number } | null
  productTypes: { value: string; count: number }[] | null
  hasVariantStructure: boolean
  signals: string[]
}

export interface MappingResponse {
  fileId: string
  analysis: { rowCount: number; generatedAt: string; durationMs: number; duplicateColumns: string[][] }
  profile: DatasetProfile
  columns: MappingColumn[]
  summary: { total: number; approved: number; needsReview: number; shopify: number; metafield: number; ignored: number; unassigned: number }
  issues: MappingIssue[]
}

export interface MetafieldType {
  id: string
  label: string
  category: string
  description: string
}
export interface MetafieldCatalog {
  types: MetafieldType[]
  ownerTypes: OwnerType[]
  defaultNamespace: string
  /** standard product-admin fields one attribute may feed */
  fields: ShopifyField[]
  levels: { id: string; label: string }[]
}
export type Destination = 'metafield' | 'tag' | 'field' | 'option'
export type OwnerType = 'PRODUCT' | 'VARIANT'
export type DefinitionStatus = 'SUGGESTED' | 'APPROVED' | 'EXCLUDED'

export interface MetafieldDef {
  id: string
  source: { kind: 'column' | 'attribute'; column: string; key: string; label: string }
  stats: {
    type: string
    nonEmpty: number
    fillRate: number
    distinct: number
    distinctExact: boolean
    unique: boolean
    samples: string[]
    maxLength: number
  }
  destination: Destination
  targetField: string | null
  targetLabel: string | null
  config: Record<string, string> | null
  ownerType: OwnerType
  namespace: string
  key: string
  name: string
  description: string | null
  type: string
  status: DefinitionStatus
  confidence: Confidence
  reason: string
  isVariantAxis: boolean
  typeWarning: string | null
  conflict: string | null
  sharedWith: string | null
}

export interface MetafieldsResponse {
  fileId: string
  rowCount: number
  packed: { column: string; rowsWithData: number; keyCount: number; truncated: boolean }[]
  variantAxes: string[]
  definitions: MetafieldDef[]
  summary: {
    total: number; approved: number; suggested: number; excluded: number; conflicts: number
    byDestination: Record<Destination, number>
  }
  issues: { level: 'error' | 'warning' | 'info'; code: string; message: string }[]
}

export interface MetaobjectField {
  key: string
  name: string
  type: string
  /** where the value comes from; null = an empty field added by the user */
  from: string | null
}
export interface MetaobjectEntry {
  handle: string
  display: string
  values: Record<string, unknown>
  referencedBy: number
}
export interface MetaobjectDef {
  id: string
  kind: 'values' | 'json' | 'group'
  type: string
  name: string
  displayField: string
  fields: MetaobjectField[]
  list: boolean
  status: DefinitionStatus
  confidence: Confidence
  reason: string
  entryCount: number
  referencingRows: number
  consistency: number | null
  truncated: boolean
  sampleEntries: MetaobjectEntry[]
  reference: { source: string; metafield: string; ownerType: OwnerType; referenceType: string; rows: number } | null
  absorbedSources: string[]
  conflict: string | null
}
export interface MetaobjectsResponse {
  fileId: string
  rowCount: number
  definitions: MetaobjectDef[]
  summary: { total: number; approved: number; suggested: number; excluded: number; entries: number }
  issues: { level: 'error' | 'warning' | 'info'; code: string; message: string }[]
}
export interface MetaobjectEntriesResponse {
  fields: MetaobjectField[]
  entries: MetaobjectEntry[]
  offset: number
  limit: number
  total: number
  available: number
}

// ---- validation, preview and package (phases 6 and 7)
export type IssueLevel = 'error' | 'warning' | 'info'
export interface RuleSummary { code: string; level: IssueLevel; title: string; count: number }
export interface ValidationRun {
  id: string
  createdAt: string
  errors: number
  warnings: number
  infos: number
  products: number
  variants: number
  /** data or decisions changed after this run */
  stale: boolean
  rules: RuleSummary[]
}
export interface ValidationResponse {
  fileId: string
  settings: { imageBaseUrl: string | null; testMode: boolean }
  run: ValidationRun | null
}
export interface ValidationIssue {
  code: string
  level: IssueLevel
  message: string
  handle?: string
  sku?: string
  row?: number
  field?: string
}
export interface IssuesResponse { items: ValidationIssue[]; offset: number; limit: number; total: number }

export interface DraftMetafield {
  ownerType: OwnerType
  namespace: string
  key: string
  type: string
  value: string | null
  raw: string
  problem?: string
  ref?: { type: string; handles: string[]; missing: string[] }
}
export interface DraftVariant {
  row: number
  sku: string | null
  price: string | null
  compareAtPrice: string | null
  barcode: string | null
  weight: number | null
  weightUnit: string | null
  inventoryQuantity: number | null
  options: string[]
  metafields: DraftMetafield[]
}
export interface DraftProduct {
  key: string
  rows: number[]
  title: string | null
  handle: string
  handleGenerated: boolean
  vendor: string | null
  productType: string | null
  collections: string[]
  tags: string[]
  status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' | null
  optionNames: string[]
  variants: DraftVariant[]
  media: { src: string; alt: string | null }[]
  metafields: DraftMetafield[]
}
export interface BuildStats {
  rowsRead: number
  skippedStoreView: number
  skippedType: { type: string; count: number }[]
  orphanVariants: number
  parentsWithoutChildren: number
  salePricesApplied: number
  salePricesSkipped: number
  products: number
  variants: number
  images: number
}
export interface ProductsResponse {
  items: DraftProduct[]
  offset: number
  limit: number
  total: number
  stats: BuildStats
  builtAt: string
}
export interface PackageInfo {
  id: string
  createdAt: string
  counts: Record<string, number>
  files: { name: string; size: number; description: string }[]
  warnings: number
  stale: boolean
}
export interface PackageResponse { package: PackageInfo | null }

export interface ProjectInput {
  name: string
  description?: string | null
  sourcePlatform?: string | null
}
