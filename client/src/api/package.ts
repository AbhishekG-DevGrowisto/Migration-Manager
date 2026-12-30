import type { IssuesResponse, PackageResponse, ProductsResponse, ValidationResponse } from '../types'
import { api } from './client'

const path = (projectId: string, fileId: string, suffix = '') => `/projects/${projectId}/files/${fileId}${suffix}`

export const packageApi = {
  validation: (projectId: string, fileId: string) => api<ValidationResponse>(path(projectId, fileId, '/validation')),
  validate: (projectId: string, fileId: string) => api<ValidationResponse>(path(projectId, fileId, '/validation/run'), { method: 'POST' }),
  issues: (projectId: string, fileId: string, code: string, offset: number, limit: number) =>
    api<IssuesResponse>(path(projectId, fileId, `/validation/issues?code=${encodeURIComponent(code)}&offset=${offset}&limit=${limit}`)),
  setImageBaseUrl: (projectId: string, fileId: string, imageBaseUrl: string | null) =>
    api<{ imageBaseUrl: string | null; testMode: boolean }>(path(projectId, fileId, '/settings'), { method: 'PUT', body: JSON.stringify({ imageBaseUrl }) }),
  setTestMode: (projectId: string, fileId: string, testMode: boolean) =>
    api<{ imageBaseUrl: string | null; testMode: boolean }>(path(projectId, fileId, '/settings'), { method: 'PUT', body: JSON.stringify({ testMode }) }),
  products: (projectId: string, fileId: string, q: string, offset: number, limit: number) =>
    api<ProductsResponse>(path(projectId, fileId, `/products?q=${encodeURIComponent(q)}&offset=${offset}&limit=${limit}`)),
  get: (projectId: string, fileId: string) => api<PackageResponse>(path(projectId, fileId, '/package')),
  generate: (projectId: string, fileId: string) => api<PackageResponse>(path(projectId, fileId, '/package'), { method: 'POST' }),
  downloadUrl: (projectId: string, fileId: string, name?: string) =>
    `/api${path(projectId, fileId, name ? `/package/files/${encodeURIComponent(name)}` : '/package/download')}`,
}
