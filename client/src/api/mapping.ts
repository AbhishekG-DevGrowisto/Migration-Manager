import type { Confidence, FieldCatalog, MappingResponse, TargetType } from '../types'
import { api } from './client'

const path = (projectId: string, fileId: string, suffix = '') => `/projects/${projectId}/files/${fileId}${suffix}`

export interface ColumnDecision {
  column: string
  targetType: TargetType
  targetField?: string | null
  config?: Record<string, string> | null
}

export const mappingApi = {
  fields: () => api<FieldCatalog>('/shopify-fields'),
  get: (projectId: string, fileId: string) => api<MappingResponse>(path(projectId, fileId, '/mapping')),
  update: (projectId: string, fileId: string, decision: ColumnDecision) =>
    api<MappingResponse>(path(projectId, fileId, '/mapping/column'), { method: 'PUT', body: JSON.stringify(decision) }),
  /** `columns` limits the approval to those columns (used for a single row). */
  approve: (projectId: string, fileId: string, minConfidence: Confidence, columns?: string[]) =>
    api<{ approved: number; mapping: MappingResponse }>(path(projectId, fileId, '/mapping/approve'), {
      method: 'POST',
      body: JSON.stringify({ minConfidence, columns }),
    }),
  reset: (projectId: string, fileId: string) => api<MappingResponse>(path(projectId, fileId, '/mapping/reset'), { method: 'POST' }),
  refresh: (projectId: string, fileId: string) =>
    api<MappingResponse>(path(projectId, fileId, '/analysis/refresh'), { method: 'POST' }),
}
