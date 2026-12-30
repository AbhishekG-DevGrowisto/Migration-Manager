import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type DragEvent } from 'react'
import { Link } from 'react-router-dom'
import { filesApi } from '../api/files'
import type { Project, SourceFile } from '../types'
import ConfirmDialog from './ConfirmDialog'
import FilePreviewModal from './FilePreviewModal'

const ACCEPT = '.csv,.tsv,.xlsx,.json'

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function FilesCard({ project }: { project: Project }) {
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<SourceFile | null>(null)
  const archived = !!project.archivedAt

  const files = useQuery({ queryKey: ['files', project.id], queryFn: () => filesApi.list(project.id) })

  const upload = useMutation({
    mutationFn: async (list: File[]) => {
      // Sequential: one failure should not hide the others' results.
      const errors: string[] = []
      for (const f of list) {
        try {
          await filesApi.upload(project.id, f)
        } catch (err) {
          errors.push(`${f.name}: ${(err as Error).message}`)
        }
      }
      if (errors.length) throw new Error(errors.join('\n'))
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['files', project.id] })
      qc.invalidateQueries({ queryKey: ['project', project.id] })
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      if (input.current) input.current.value = ''
    },
  })

  const remove = useMutation({
    mutationFn: (f: SourceFile) => filesApi.remove(project.id, f.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['files', project.id] })
      setDeleting(null)
    },
  })

  const pick = (list: FileList | null) => {
    if (list && list.length > 0 && !archived) upload.mutate(Array.from(list))
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    pick(e.dataTransfer.files)
  }

  // Always read the freshest copy, so a re-parsed sheet shows up in the open preview.
  const previewFile = files.data?.find((f) => f.id === previewId) ?? null

  return (
    <div className="card">
      <div className="card-head">
        <h2>Source files</h2>
        <span className="muted small">CSV/TSV up to 200 MB · JSON up to 100 MB · Excel (.xlsx) up to 50 MB · originals are never modified</span>
      </div>

      <div
        className={`dropzone ${dragging ? 'dropzone-active' : ''} ${archived ? 'dropzone-disabled' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!archived) setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p>{archived ? 'Restore this project to upload files.' : 'Drag files here, or'}</p>
        <button className="btn" disabled={archived || upload.isPending} onClick={() => input.current?.click()}>
          {upload.isPending ? 'Uploading…' : 'Choose files'}
        </button>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => pick(e.target.files)} />
      </div>

      {upload.isError && <div className="banner banner-error pre">{upload.error.message}</div>}
      {files.isError && <div className="banner banner-error">{files.error.message}</div>}

      {files.data && files.data.length === 0 && <div className="empty"><p>No files uploaded yet.</p></div>}
      {files.data && files.data.length > 0 && (
        <table className="table files-table">
          <thead>
            <tr><th>File</th><th>Type</th><th>Rows</th><th>Columns</th><th>Size</th><th>Uploaded</th><th aria-label="Actions" /></tr>
          </thead>
          <tbody>
            {files.data.map((f) => (
              <tr key={f.id}>
                <td>
                  {f.originalName}
                  {f.status === 'FAILED' && <div className="small error-text">Could not parse: {f.parseError}</div>}
                  {f.selectedSheet && f.sheets && f.sheets.length > 1 && <div className="muted small">Sheet: {f.selectedSheet}</div>}
                </td>
                <td><span className="badge">{f.format.toUpperCase()}</span></td>
                <td>{f.status === 'PARSED' ? f.rowCount.toLocaleString() : '—'}</td>
                <td>{f.status === 'PARSED' ? f.columns.length : '—'}</td>
                <td>{formatSize(f.size)}</td>
                <td>{new Date(f.createdAt).toLocaleString()}</td>
                <td className="actions">
                  <button className="btn btn-sm" disabled={f.status !== 'PARSED'} onClick={() => setPreviewId(f.id)}>Preview</button>
                  {f.status === 'PARSED' ? (
                    <>
                      <Link className="btn btn-sm btn-primary-outline" to={`/projects/${project.id}/files/${f.id}/mapping`}>Map fields</Link>
                      <Link className="btn btn-sm btn-primary-outline" to={`/projects/${project.id}/files/${f.id}/metafields`}>Attributes</Link>
                      <Link className="btn btn-sm btn-primary-outline" to={`/projects/${project.id}/files/${f.id}/metaobjects`}>Metaobjects</Link>
                      <Link className="btn btn-sm btn-primary-outline" to={`/projects/${project.id}/files/${f.id}/validation`}>Validate</Link>
                      <Link className="btn btn-sm btn-primary-outline" to={`/projects/${project.id}/files/${f.id}/package`}>Package</Link>
                    </>
                  ) : (
                    <button className="btn btn-sm" disabled>Map fields</button>
                  )}
                  <button className="btn btn-sm btn-danger-outline" onClick={() => setDeleting(f)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {previewFile && <FilePreviewModal file={previewFile} onClose={() => setPreviewId(null)} />}
      {deleting && (
        <ConfirmDialog
          title="Delete file?"
          message={`"${deleting.originalName}" and its parsed data will be removed from this project. This cannot be undone.`}
          confirmLabel="Delete file"
          busy={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting)}
          onClose={() => { setDeleting(null); remove.reset() }}
        />
      )}
    </div>
  )
}
