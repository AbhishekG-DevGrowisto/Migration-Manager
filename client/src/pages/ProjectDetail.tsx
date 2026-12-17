import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../api/client'
import { projectsApi } from '../api/projects'
import ConfirmDialog from '../components/ConfirmDialog'
import FilesCard from '../components/FilesCard'
import ProjectFormModal from '../components/ProjectFormModal'
import StatusBadge from '../components/StatusBadge'
import WorkflowStepper from '../components/WorkflowStepper'

export default function ProjectDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const { data: project, isPending, error } = useQuery({
    queryKey: ['project', id],
    queryFn: () => projectsApi.get(id),
  })

  const archive = useMutation({
    mutationFn: () => projectsApi.update(id, { archived: !project?.archivedAt }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const remove = useMutation({
    mutationFn: () => projectsApi.remove(id),
    onSuccess: () => {
      // Only refresh lists: invalidating ['project', id] would refetch the deleted project (404).
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      navigate('/projects')
    },
  })

  if (isPending && !error) return <p className="muted">Loading…</p>
  if (error || !project) {
    const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400)
    return (
      <div className="card empty">
        <p>{notFound ? 'Project not found.' : error?.message}</p>
        <Link to="/projects">Back to projects</Link>
      </div>
    )
  }

  return (
    <>
      <div className="crumbs"><Link to="/projects">Projects</Link> / {project.name}</div>
      <div className="page-head">
        <div>
          <h1>{project.name} <StatusBadge status={project.status} archived={!!project.archivedAt} /></h1>
          {project.description && <p className="muted">{project.description}</p>}
        </div>
        <div className="row">
          <button className="btn" onClick={() => setEditing(true)}>Edit</button>
          <button className="btn" onClick={() => archive.mutate()} disabled={archive.isPending}>
            {project.archivedAt ? 'Restore' : 'Archive'}
          </button>
          <button className="btn btn-danger-outline" onClick={() => setDeleting(true)}>Delete</button>
        </div>
      </div>

      {archive.isError && <div className="banner banner-error">{archive.error.message}</div>}

      <div className="grid-2">
        <div className="card">
          <div className="card-head"><h2>Overview</h2></div>
          <dl className="details">
            <dt>Source platform</dt><dd>{project.sourcePlatform ?? '—'}</dd>
            <dt>Current step</dt><dd>{project.currentStep}</dd>
            <dt>Created</dt><dd>{new Date(project.createdAt).toLocaleString()}</dd>
            <dt>Last updated</dt><dd>{new Date(project.updatedAt).toLocaleString()}</dd>
            <dt>Project ID</dt><dd><code>{project.id}</code></dd>
          </dl>
        </div>
        <div className="card">
          <div className="card-head"><h2>Migration workflow</h2></div>
          <WorkflowStepper current={project.currentStep} />
        </div>
      </div>

      <FilesCard project={project} />

      {editing && <ProjectFormModal project={project} onClose={() => setEditing(false)} />}
      {deleting && (
        <ConfirmDialog
          title="Delete project?"
          message={`"${project.name}" and all of its stored files and data will be permanently deleted from this computer. This cannot be undone.`}
          confirmLabel="Delete project"
          busy={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => { setDeleting(false); remove.reset() }}
        />
      )}
    </>
  )
}
