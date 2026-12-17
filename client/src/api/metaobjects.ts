import type { DefinitionStatus, MetaobjectEntriesResponse, MetaobjectField, MetaobjectsResponse } from '../types'
import { api } from './client'

const path = (projectId: string, fileId: string, suffix = '') => `/projects/${projectId}/files/${fileId}/metaobjects${suffix}`

export interface MetaobjectPatch {
  type?: string
  name?: string
  displayField?: string
  fields?: MetaobjectField[]
  status?: DefinitionStatus
}

export const metaobjectsApi = {
  get: (projectId: string, fileId: string) => api<MetaobjectsResponse>(path(projectId, fileId)),
  update: (projectId: string, fileId: string, moId: string, patch: MetaobjectPatch) =>
    api<MetaobjectsResponse>(path(projectId, fileId, `/${moId}`), { method: 'PUT', body: JSON.stringify(patch) }),
  entries: (projectId: string, fileId: string, moId: string, offset: number, limit: number) =>
    api<MetaobjectEntriesResponse>(path(projectId, fileId, `/${moId}/entries?offset=${offset}&limit=${limit}`)),
  reset: (projectId: string, fileId: string) => api<MetaobjectsResponse>(path(projectId, fileId, '/reset'), { method: 'POST' }),
}
