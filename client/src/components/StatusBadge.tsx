import { statusLabels, type ProjectStatus } from '../types'

export default function StatusBadge({ status, archived }: { status: ProjectStatus; archived?: boolean }) {
  if (archived) return <span className="badge badge-archived">Archived</span>
  return <span className={`badge badge-${status.toLowerCase()}`}>{statusLabels[status]}</span>
}
