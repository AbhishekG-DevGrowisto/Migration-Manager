import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { filesApi } from '../api/files'
import { metafieldsApi, type DefinitionPatch } from '../api/metafields'
import { projectsApi } from '../api/projects'
import ConfirmDialog from '../components/ConfirmDialog'
import DefinitionFormModal from '../components/DefinitionFormModal'
import type { Destination, MetafieldDef, MetafieldsResponse } from '../types'

const DESTINATION_LABELS: Record<Destination, string> = { tag: 'Product tag', field: 'Shopify field', option: 'Variant option', metafield: 'Metafield' }

const FILTERS = [
  ['all', 'All'],
  ['tag', 'Product tags'],
  ['field', 'Shopify fields'],
  ['option', 'Variant options'],
  ['metafield', 'Metafields'],
  ['pending', 'Waiting for a decision'],
  ['approved', 'Approved'],
  ['excluded', 'Excluded'],
  ['attention', 'Warnings and clashes'],
] as const
type Filter = (typeof FILTERS)[number][0]

const matches = (d: MetafieldDef, f: Filter) => {
  switch (f) {
    case 'pending': return d.status === 'SUGGESTED'
    case 'approved': return d.status === 'APPROVED'
    case 'excluded': return d.status === 'EXCLUDED'
    case 'tag': case 'field': case 'option': case 'metafield': return d.destination === f && d.status !== 'EXCLUDED'
    case 'attention': return !!d.typeWarning || !!d.conflict
    default: return true
  }
}

export default function MetafieldsPage() {
  const { id = '', fileId = '' } = useParams()
  const qc = useQueryClient()
  const key = ['metafields', id, fileId]
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState('')

  const project = useQuery({ queryKey: ['project', id], queryFn: () => projectsApi.get(id) })
  const files = useQuery({ queryKey: ['files', id], queryFn: () => filesApi.list(id) })
  const catalog = useQuery({ queryKey: ['metafield-types'], queryFn: metafieldsApi.catalog, staleTime: Infinity })
  const query = useQuery({ queryKey: key, queryFn: () => metafieldsApi.get(id, fileId) })

  const set = (data: MetafieldsResponse) => {
    qc.setQueryData(key, data)
    qc.invalidateQueries({ queryKey: ['project', id] })
  }

  const update = useMutation({
    mutationFn: (v: { defId: string; patch: DefinitionPatch }) => metafieldsApi.update(id, fileId, v.defId, v.patch),
    onSuccess: (data) => { set(data); setEditingId(null) },
  })
  const bulk = useMutation({
    mutationFn: (v: { action: 'approve' | 'exclude' | 'restore'; ids: string[] }) => metafieldsApi.bulk(id, fileId, v.action, v.ids),
    onSuccess: (r, v) => {
      set(r.metafields)
      const verb = v.action === 'approve' ? 'approved' : v.action === 'exclude' ? 'excluded' : 'restored'
      setNotice(`${r.changed} definition(s) ${verb}.${r.skipped.length ? ` ${r.skipped.length} skipped because they clash with another definition.` : ''}`)
    },
  })
  const reset = useMutation({
    mutationFn: () => metafieldsApi.reset(id, fileId),
    onSuccess: (data) => { set(data); setResetting(false); setNotice('Recommendations regenerated.') },
  })

  const data = query.data
  const typeLabel = (typeId: string) => catalog.data?.types.find((t) => t.id === typeId)?.label ?? typeId
  const fileName = files.data?.find((f) => f.id === fileId)?.originalName ?? 'File'
  const editing = data?.definitions.find((d) => d.id === editingId) ?? null

  const visible = useMemo(() => {
    if (!data) return []
    const term = search.trim().toLowerCase()
    return data.definitions.filter(
      (d) =>
        matches(d, filter) &&
        (!term || d.source.label.toLowerCase().includes(term) || (d.destination === 'metafield' && `${d.namespace}.${d.key}`.toLowerCase().includes(term))),
    )
  }, [data, filter, search])

  const approvable = visible.filter((d) => d.status === 'SUGGESTED' && !d.conflict).map((d) => d.id)
  const excludable = visible.filter((d) => d.status === 'SUGGESTED').map((d) => d.id)
  const busy = update.isPending || bulk.isPending || reset.isPending
  // the edit dialog shows its own save error
  const error = query.error ?? bulk.error ?? reset.error ?? (editingId ? null : update.error)

  return (
    <>
      <div className="crumbs">
        <Link to="/projects">Projects</Link> / <Link to={`/projects/${id}`}>{project.data?.name ?? 'Project'}</Link> / Attributes and metafields
      </div>
      <div className="page-head">
        <div>
          <h1>Attributes and metafields</h1>
          <p className="muted">{fileName}{data ? ` · ${data.rowCount.toLocaleString()} rows` : ''} · nothing is created in Shopify at this stage</p>
        </div>
        <div className="row">
          <Link className="btn" to={`/projects/${id}/files/${fileId}/mapping`}>Back to field mapping</Link>
          <Link className="btn btn-primary-outline" to={`/projects/${id}/files/${fileId}/metaobjects`}>Metaobjects</Link>
          <button className="btn btn-danger-outline" onClick={() => setResetting(true)} disabled={busy || !data}>Reset recommendations</button>
        </div>
      </div>

      {error && <div className="banner banner-error">{error.message}</div>}
      {query.isPending && !query.error && (
        <div className="card empty"><p>Reading attribute values… large files can take a few seconds the first time.</p></div>
      )}

      {data && (
        <>
          <div className="cards">
            <div className="card stat"><div className="stat-value">{data.summary.approved}<span className="of"> / {data.summary.total}</span></div><div className="stat-label">Approved</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.byDestination.tag}</div><div className="stat-label">Product tags</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.byDestination.field}</div><div className="stat-label">Shopify fields</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.byDestination.option}</div><div className="stat-label">Variant options</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.byDestination.metafield}</div><div className="stat-label">Metafields</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.excluded}</div><div className="stat-label">Excluded</div></div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h2>Where these come from</h2></div>
              <div className="pad">
                <ul className="signals">
                  <li>{data.definitions.filter((d) => d.source.kind === 'column').length} column(s) you set to “Keep as a metafield” in field mapping.</li>
                  {data.packed.map((p) => (
                    <li key={p.column}>
                      <code>{p.column}</code>: {p.keyCount} different attribute(s) found on {p.rowsWithData.toLocaleString()} rows.
                    </li>
                  ))}
                  {data.variantAxes.length > 0 && (
                    <li>The source builds its variants from {data.variantAxes.map((a) => <code key={a} className="chip">{a}</code>)}, so these are recommended as variant options.</li>
                  )}
                </ul>
                <p className="small muted">
                  Each attribute is sent where it belongs in Shopify’s product admin: Yes/No flags become tags, barcodes and costs go to their
                  standard fields, and only what has no standard home becomes a metafield. These are suggestions: approve, change or exclude each one.
                </p>
              </div>
            </div>
            <div className="card">
              <div className="card-head"><h2>Status</h2></div>
              <ul className="issues">
                {data.issues.length === 0 && <li className="issue issue-info">Every definition is decided and consistent.</li>}
                {data.issues.map((i) => (
                  <li key={i.code} className={`issue issue-${i.level}`}><span className="issue-tag">{i.level}</span> {i.message}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="card">
            <div className="toolbar">
              <input className="search" placeholder="Search by source or namespace.key…" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Filter definitions">
                {FILTERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
              <button className="btn btn-primary" disabled={busy || approvable.length === 0} onClick={() => bulk.mutate({ action: 'approve', ids: approvable })}>
                Approve shown ({approvable.length})
              </button>
              <button className="btn" disabled={busy || excludable.length === 0} onClick={() => bulk.mutate({ action: 'exclude', ids: excludable })}>
                Exclude shown ({excludable.length})
              </button>
            </div>
            {notice && <div className="banner banner-ok" onClick={() => setNotice('')}>{notice}</div>}

            <div className="table-scroll">
              <table className="table mapping-table defs-table">
                <thead>
                  <tr><th>Source</th><th>Sample values</th><th>Goes to</th><th>Why</th><th aria-label="Decision" /></tr>
                </thead>
                <tbody>
                  {visible.length === 0 && <tr><td colSpan={5} className="empty">Nothing to show.</td></tr>}
                  {visible.map((d) => (
                    <tr key={d.id} className={d.status === 'APPROVED' ? 'row-approved' : d.status === 'EXCLUDED' ? 'row-excluded' : ''}>
                      <td>
                        <code className="colname">{d.source.label}</code>
                        <div className="small muted">
                          <span className="badge">{d.stats.type}</span>{' '}
                          {Math.round(d.stats.fillRate * 100)}% filled · {d.stats.distinctExact ? '' : '~'}{d.stats.distinct.toLocaleString()} distinct
                        </div>
                        <div className="small muted">
                          {d.source.kind === 'attribute' ? <>inside <code>{d.source.column}</code></> : 'whole column'}
                          {d.isVariantAxis && <span className="badge badge-axis">builds variants</span>}
                        </div>
                      </td>
                      <td className="samples">
                        {d.stats.samples.slice(0, 3).map((s) => <div key={s} className="sample" title={s}>{s}</div>)}
                        {d.stats.samples.length === 0 && <span className="muted">—</span>}
                      </td>
                      <td>
                        <span className={`badge dest-${d.destination}`}>{DESTINATION_LABELS[d.destination]}</span>
                        {d.destination === 'tag' && (d.config?.tagMode === 'value' ? (
                          <div className="small">One tag per value{d.config?.prefix ? <>, prefixed <code>{d.config.prefix}: </code></> : ''}</div>
                        ) : (
                          <div className="small">Tag <code>{d.config?.tag}</code> when the value is Yes</div>
                        ))}
                        {d.destination === 'field' && <div className="small">{d.targetLabel}</div>}
                        {d.destination === 'option' && <div className="small">Option <code>{d.config?.optionName}</code></div>}
                        {d.destination === 'metafield' && (
                          <>
                            <div><code className="colname">{d.namespace}.{d.key}</code></div>
                            <div className="small">{d.name}</div>
                            <div className="small muted">
                              <span className="badge">{d.ownerType === 'VARIANT' ? 'Variant' : 'Product'}</span> {typeLabel(d.type)}
                            </div>
                          </>
                        )}
                        {d.sharedWith && <div className="small muted">Shared with “{d.sharedWith}”</div>}
                        <button className="btn btn-sm edit-btn" disabled={busy || !catalog.data} onClick={() => { update.reset(); setEditingId(d.id) }}>Edit</button>
                      </td>
                      <td className="why">
                        <span className={`badge conf-${d.confidence}`}>{d.confidence}</span>
                        <div className="small muted">{d.reason}</div>
                        {d.typeWarning && <div className="small warn-text">⚠ {d.typeWarning}</div>}
                        {d.conflict && <div className="small error-text">✕ {d.conflict}</div>}
                      </td>
                      <td className="actions">
                        {d.status === 'APPROVED' && <span className="approved-tag">✓ Approved</span>}
                        {d.status === 'EXCLUDED' && <span className="muted">Excluded</span>}
                        {d.status === 'SUGGESTED' && (
                          <button className="btn btn-sm" disabled={busy || !!d.conflict} title={d.conflict ?? 'Keep this definition'}
                            onClick={() => update.mutate({ defId: d.id, patch: { status: 'APPROVED' } })}>Approve</button>
                        )}
                        {d.status !== 'EXCLUDED' ? (
                          <button className="btn btn-sm" disabled={busy} onClick={() => update.mutate({ defId: d.id, patch: { status: 'EXCLUDED' } })}>Exclude</button>
                        ) : (
                          <button className="btn btn-sm" disabled={busy} onClick={() => update.mutate({ defId: d.id, patch: { status: 'SUGGESTED' } })}>Restore</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {editing && catalog.data && (
        <DefinitionFormModal
          key={editing.id}
          definition={editing}
          catalog={catalog.data}
          busy={update.isPending}
          error={update.error?.message}
          onSave={(patch) => update.mutate({ defId: editing.id, patch })}
          onClose={() => { setEditingId(null); update.reset() }}
        />
      )}
      {resetting && (
        <ConfirmDialog
          title="Reset all recommendations?"
          message="Every metafield decision for this file (approved, excluded and edited) will be discarded and recommended again from scratch."
          confirmLabel="Reset"
          busy={reset.isPending}
          error={reset.error?.message}
          onConfirm={() => reset.mutate()}
          onClose={() => { setResetting(false); reset.reset() }}
        />
      )}
    </>
  )
}
