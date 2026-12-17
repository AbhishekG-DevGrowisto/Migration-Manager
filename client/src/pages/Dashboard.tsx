import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { projectsApi } from '../api/projects'
import ProjectFormModal from '../components/ProjectFormModal'
import StatusBadge from '../components/StatusBadge'
import { PROJECT_STATUSES, statusLabels } from '../types'

export default function Dashboard() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const { data, isPending, error } = useQuery({ queryKey: ['dashboard'], queryFn: projectsApi.stats })

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Prepare complex product data for Shopify, entirely on your computer.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>New project</button>
      </div>

      {error && <div className="banner banner-error">{error.message}</div>}
      {isPending && !error && <p className="muted">Loading…</p>}

      {data && (
        <>
          <div className="cards">
            <div className="card stat">
              <div className="stat-value">{data.total}</div>
              <div className="stat-label">Active projects</div>
            </div>
            {PROJECT_STATUSES.map((s) => (
              <div className="card stat" key={s}>
                <div className="stat-value">{data.byStatus[s]}</div>
                <div className="stat-label">{statusLabels[s]}</div>
              </div>
            ))}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Recent projects</h2>
              <Link to="/projects">View all{data.archived ? ` (${data.archived} archived)` : ''}</Link>
            </div>
            {data.recent.length === 0 ? (
              <div className="empty">
                <p>No migration projects yet.</p>
                <button className="btn btn-primary" onClick={() => setCreating(true)}>Create your first project</button>
              </div>
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Name</th><th>Source</th><th>Status</th><th>Updated</th></tr>
                </thead>
                <tbody>
                  {data.recent.map((p) => (
                    <tr key={p.id}>
                      <td><Link to={`/projects/${p.id}`}>{p.name}</Link></td>
                      <td>{p.sourcePlatform ?? '—'}</td>
                      <td><StatusBadge status={p.status} /></td>
                      <td>{new Date(p.updatedAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {creating && (
        <ProjectFormModal onClose={() => setCreating(false)} onSaved={(p) => navigate(`/projects/${p.id}`)} />
      )}
    </>
  )
}
