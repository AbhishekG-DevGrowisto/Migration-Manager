import type { FilePreview, SourceFile } from '../types'
import { api } from './client'

export const filesApi = {
  list: (projectId: string) => api<SourceFile[]>(`/projects/${projectId}/files`),
  upload: (projectId: string, file: File) => {
    const body = new FormData()
    body.append('file', file)
    return api<SourceFile>(`/projects/${projectId}/files`, { method: 'POST', body })
  },
  preview: (projectId: string, fileId: string, offset: number, limit: number) =>
    api<FilePreview>(`/projects/${projectId}/files/${fileId}/preview?offset=${offset}&limit=${limit}`),
  reparse: (projectId: string, fileId: string, sheet: string) =>
    api<SourceFile>(`/projects/${projectId}/files/${fileId}/reparse`, { method: 'POST', body: JSON.stringify({ sheet }) }),
  remove: (projectId: string, fileId: string) =>
    api<void>(`/projects/${projectId}/files/${fileId}`, { method: 'DELETE' }),
}
