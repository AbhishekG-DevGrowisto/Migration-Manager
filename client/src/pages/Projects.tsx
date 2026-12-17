import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { projectsApi } from '../api/projects'
import ConfirmDialog from '../components/ConfirmDialog'
import ProjectFormModal from '../components/ProjectFormModal'
import StatusBadge from '../components/StatusBadge'
import { PROJECT_STATUSES, statusLabels, type Project, type ProjectStatus } from '../types'

export default function Projects() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<ProjectStatus | ''>('')
  const [archived, setArchived] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Project | null>(null)

  const { data, isPending, error } = useQuery({
    queryKey: ['projects', { search, status, archived }],
    queryFn: () => projectsApi.list({ search, status, archived }),
  })

  const archive = useMutation({
    mutationFn: (p: Project) => projectsApi.update(p.id, { archived: !p.archivedAt }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const remove = useMutation({
    mutationFn: (p: Project) => projectsApi.remove(p.id),
    onSuccess: () => {
      qc.invalidateQueries()
      setDeleting(null)
    },
  })

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="muted">Each project is isolated, with its own files and data.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>New project</button>
      </div>

      <div className="card">
        <div className="toolbar">
          <input className="search" placeholder="Search projects…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus | '')}>
            <option value="">All statuses</option>
            {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{statusLabels[s]}</option>)}
          </select>
          <label className="check">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            Show archived
          </label>
        </div>

        {error && <div className="banner banner-error">{error.message}</div>}
        {archive.isError && <div className="banner banner-error">{archive.error.message}</div>}
        {isPending && !error && <p className="muted pad">Loading…</p>}
        {data && data.length === 0 && (
          <div className="empty">
            <p>{search || status || archived ? 'No projects match your filters.' : 'No migration projects yet.'}</p>
          </div>
        )}
        {data && data.length > 0 && (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Source</th><th>Status</th><th>Created</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/projects/${p.id}`}>{p.name}</Link>
                    {p.description && <div className="muted small">{p.description}</div>}
                  </td>
                  <td>{p.sourcePlatform ?? '—'}</td>
                  <td><StatusBadge status={p.status} archived={!!p.archivedAt} /></td>
                  <td>{new Date(p.createdAt).toLocaleDateString()}</td>
                  <td className="actions">
                    <button className="btn btn-sm" onClick={() => archive.mutate(p)} disabled={archive.isPending}>
                      {p.archivedAt ? 'Restore' : 'Archive'}
                    </button>
                    <button className="btn btn-sm btn-danger-outline" onClick={() => setDeleting(p)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {creating && (
        <ProjectFormModal onClose={() => setCreating(false)} onSaved={(p) => navigate(`/projects/${p.id}`)} />
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete project?"
          message={`"${deleting.name}" and all of its stored files and data will be permanently deleted from this computer. This cannot be undone.`}
          confirmLabel="Delete project"
          busy={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting)}
          onClose={() => { setDeleting(null); remove.reset() }}
        />
      )}
    </>
  )
}
