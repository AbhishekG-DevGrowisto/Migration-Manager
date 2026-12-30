import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { NavLink, Outlet, useMatch } from 'react-router-dom'
import { filesApi } from '../api/files'
import { projectsApi } from '../api/projects'

const LAST_KEY = 'smm:last-work'
interface Work { projectId: string; fileId: string | null }

const readLast = (): Work | null => {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as Work | null
    return v && typeof v.projectId === 'string' ? v : null
  } catch {
    return null
  }
}

/** The project and file the migration steps in the sidebar apply to: the one on screen, else the last one used, else the newest. */
function useWork(): { work: Work | null; projectName: string | null } {
  const onFile = useMatch('/projects/:id/files/:fileId/*')
  const onProject = useMatch('/projects/:id')
  const fromUrl: Work | null = onFile?.params.id
    ? { projectId: onFile.params.id, fileId: onFile.params.fileId ?? null }
    : onProject?.params.id
      ? { projectId: onProject.params.id, fileId: null }
      : null

  useEffect(() => {
    if (!fromUrl) return
    try {
      const prev = readLast()
      const keepFile = fromUrl.fileId ?? (prev?.projectId === fromUrl.projectId ? prev.fileId : null)
      localStorage.setItem(LAST_KEY, JSON.stringify({ projectId: fromUrl.projectId, fileId: keepFile }))
    } catch {
      /* storage unavailable: the sidebar falls back to the newest project */
    }
  }, [fromUrl?.projectId, fromUrl?.fileId]) // eslint-disable-line react-hooks/exhaustive-deps

  const last = fromUrl ?? readLast()
  const projects = useQuery({ queryKey: ['projects', 'sidebar'], queryFn: () => projectsApi.list({}), enabled: !last })
  const projectId = last?.projectId ?? projects.data?.[0]?.id ?? null
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId!), enabled: !!projectId, retry: false })
  const files = useQuery({ queryKey: ['files', projectId], queryFn: () => filesApi.list(projectId!), enabled: !!projectId && !last?.fileId, retry: false })

  if (!projectId) return { work: null, projectName: null }
  const fileId = last?.fileId ?? files.data?.find((f) => f.status === 'PARSED')?.id ?? null
  return { work: { projectId, fileId }, projectName: project.data?.name ?? null }
}

export default function AppLayout() {
  const { work, projectName } = useWork()
  const base = work ? `/projects/${work.projectId}` : null
  const fileBase = work?.fileId ? `${base}/files/${work.fileId}` : null

  const steps: { label: string; to: string | null; hint: string }[] = [
    { label: 'File Upload', to: base, hint: 'Open a project first' },
    { label: 'Analysis & Mapping', to: fileBase ? `${fileBase}/mapping` : null, hint: 'Upload a file first' },
    { label: 'Metafields', to: fileBase ? `${fileBase}/metafields` : null, hint: 'Upload a file first' },
    { label: 'Metaobjects', to: fileBase ? `${fileBase}/metaobjects` : null, hint: 'Upload a file first' },
    { label: 'Validation', to: fileBase ? `${fileBase}/validation` : null, hint: 'Upload a file first' },
    { label: 'Preview & Package', to: fileBase ? `${fileBase}/package` : null, hint: 'Upload a file first' },
  ]

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span>Migration Manager</span>
        </div>
        <nav>
          <NavLink to="/" end className="nav-item">Dashboard</NavLink>
          <NavLink to="/projects" end className="nav-item">Projects</NavLink>
        </nav>
        <div className="nav-section">Migration steps</div>
        {projectName && <div className="nav-project" title={projectName}>{projectName}</div>}
        <nav>
          {steps.map((s, i) =>
            s.to ? (
              <NavLink key={s.label} to={s.to} end className="nav-item">
                <span className="nav-num">{i + 1}</span>{s.label}
              </NavLink>
            ) : (
              <div key={s.label} className="nav-item disabled" title={s.hint}>
                <span className="nav-num">{i + 1}</span>{s.label}
              </div>
            ),
          )}
        </nav>
        <div className="sidebar-foot">Local-only · no Shopify connection</div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  )
}
