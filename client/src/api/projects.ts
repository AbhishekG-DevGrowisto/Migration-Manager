import type { DashboardStats, Project, ProjectInput, ProjectStatus } from '../types'
import { api } from './client'

export interface ProjectFilters {
  search?: string
  status?: ProjectStatus | ''
  archived?: boolean
}

export const projectsApi = {
  list: (f: ProjectFilters = {}) => {
    const q = new URLSearchParams()
    if (f.search) q.set('search', f.search)
    if (f.status) q.set('status', f.status)
    q.set('archived', String(!!f.archived))
    return api<Project[]>(`/projects?${q}`)
  },
  get: (id: string) => api<Project>(`/projects/${id}`),
  create: (input: ProjectInput) => api<Project>('/projects', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, patch: Partial<ProjectInput> & { archived?: boolean; status?: ProjectStatus }) =>
    api<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: string) => api<void>(`/projects/${id}`, { method: 'DELETE' }),
  stats: () => api<DashboardStats>('/dashboard/stats'),
}
