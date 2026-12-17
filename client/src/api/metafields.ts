import type { DefinitionStatus, Destination, MetafieldCatalog, MetafieldsResponse, OwnerType } from '../types'
import { api } from './client'

const path = (projectId: string, fileId: string, suffix = '') => `/projects/${projectId}/files/${fileId}/metafields${suffix}`

export interface DefinitionPatch {
  destination?: Destination
  targetField?: string | null
  config?: Record<string, string> | null
  ownerType?: OwnerType
  namespace?: string
  key?: string
  name?: string
  description?: string | null
  type?: string
  status?: DefinitionStatus
}

export const metafieldsApi = {
  catalog: () => api<MetafieldCatalog>('/metafield-types'),
  get: (projectId: string, fileId: string) => api<MetafieldsResponse>(path(projectId, fileId)),
  update: (projectId: string, fileId: string, defId: string, patch: DefinitionPatch) =>
    api<MetafieldsResponse>(path(projectId, fileId, `/${defId}`), { method: 'PUT', body: JSON.stringify(patch) }),
  bulk: (projectId: string, fileId: string, action: 'approve' | 'exclude' | 'restore', ids: string[]) =>
    api<{ changed: number; skipped: { id: string; reason: string }[]; metafields: MetafieldsResponse }>(path(projectId, fileId, '/bulk'), {
      method: 'POST',
      body: JSON.stringify({ action, ids }),
    }),
  reset: (projectId: string, fileId: string) => api<MetafieldsResponse>(path(projectId, fileId, '/reset'), { method: 'POST' }),
}
