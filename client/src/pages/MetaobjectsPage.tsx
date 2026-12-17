import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { filesApi } from '../api/files'
import { metafieldsApi } from '../api/metafields'
import { metaobjectsApi, type MetaobjectPatch } from '../api/metaobjects'
import { projectsApi } from '../api/projects'
import ConfirmDialog from '../components/ConfirmDialog'
import MetaobjectEntriesModal from '../components/MetaobjectEntriesModal'
import MetaobjectFormModal, { fromLabel } from '../components/MetaobjectFormModal'
import type { MetaobjectDef, MetaobjectsResponse } from '../types'

const KIND_LABELS: Record<MetaobjectDef['kind'], string> = { group: 'Attribute group', json: 'JSON records', values: 'Reused values' }
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export default function MetaobjectsPage() {
  const { id = '', fileId = '' } = useParams()
  const qc = useQueryClient()
  const key = ['metaobjects', id, fileId]
  const [editingId, setEditingId] = useState<string | null>(null)
  const [entriesId, setEntriesId] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState('')

  const project = useQuery({ queryKey: ['project', id], queryFn: () => projectsApi.get(id) })
  const files = useQuery({ queryKey: ['files', id], queryFn: () => filesApi.list(id) })
  const catalog = useQuery({ queryKey: ['metafield-types'], queryFn: metafieldsApi.catalog, staleTime: Infinity })
  const query = useQuery({ queryKey: key, queryFn: () => metaobjectsApi.get(id, fileId) })

  const set = (data: MetaobjectsResponse) => {
    qc.setQueryData(key, data)
    qc.invalidateQueries({ queryKey: ['project', id] })
    qc.invalidateQueries({ queryKey: ['metaobject-entries', id, fileId] })
  }
  const update = useMutation({
    mutationFn: (v: { moId: string; patch: MetaobjectPatch }) => metaobjectsApi.update(id, fileId, v.moId, v.patch),
    onSuccess: (data) => { set(data); setEditingId(null) },
  })
  const reset = useMutation({
    mutationFn: () => metaobjectsApi.reset(id, fileId),
    onSuccess: (data) => { set(data); setResetting(false); setNotice('Suggestions regenerated.') },
  })

  const data = query.data
  const typeLabel = (typeId: string) => catalog.data?.types.find((t) => t.id === typeId)?.label ?? typeId
  const fileName = files.data?.find((f) => f.id === fileId)?.originalName ?? 'File'
  const editing = data?.definitions.find((d) => d.id === editingId) ?? null
  const viewing = data?.definitions.find((d) => d.id === entriesId) ?? null
  const busy = update.isPending || reset.isPending
  const error = query.error ?? reset.error ?? (editingId ? null : update.error)

  return (
    <>
      <div className="crumbs">
        <Link to="/projects">Projects</Link> / <Link to={`/projects/${id}`}>{project.data?.name ?? 'Project'}</Link> / Metaobjects
      </div>
      <div className="page-head">
        <div>
          <h1>Metaobjects</h1>
          <p className="muted">{fileName}{data ? ` · ${data.rowCount.toLocaleString()} rows` : ''} · nothing is created in Shopify at this stage</p>
        </div>
        <div className="row">
          <Link className="btn" to={`/projects/${id}/files/${fileId}/metafields`}>Back to attributes</Link>
          <button className="btn btn-danger-outline" onClick={() => setResetting(true)} disabled={busy || !data}>Reset suggestions</button>
        </div>
      </div>

      {error && <div className="banner banner-error">{error.message}</div>}
      {query.isPending && !query.error && (
        <div className="card empty"><p>Looking for reusable records… large files can take a few seconds the first time.</p></div>
      )}

      {data && (
        <>
          <div className="cards">
            <div className="card stat"><div className="stat-value">{data.summary.approved}<span className="of"> / {data.summary.total}</span></div><div className="stat-label">Approved</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.suggested}</div><div className="stat-label">Waiting for a decision</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.excluded}</div><div className="stat-label">Excluded</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.entries.toLocaleString()}</div><div className="stat-label">Entries in approved metaobjects</div></div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h2>What a metaobject is for</h2></div>
              <div className="pad">
                <p className="small">
                  A metaobject is a record that many products share, such as a size guide, a designer or a colour swatch. The record is stored
                  once and each product points at it, so its details (text, image, link) are edited in one place.
                </p>
                <p className="small muted">
                  Suggestions are looked for only among the attributes and columns you keep as metafields. If you approve one, the product
                  metafield becomes a reference to the entry instead of plain text. If you exclude it, the value stays a plain metafield.
                  Most value lists do not need a metaobject: approve only those whose values need details of their own.
                </p>
              </div>
            </div>
            <div className="card">
              <div className="card-head"><h2>Status</h2></div>
              <ul className="issues">
                {data.issues.length === 0 && <li className="issue issue-info">Every suggestion is decided and consistent.</li>}
                {data.issues.map((i, n) => (
                  <li key={`${i.code}-${n}`} className={`issue issue-${i.level}`}><span className="issue-tag">{i.level}</span> {i.message}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="card">
            {notice && <div className="banner banner-ok" onClick={() => setNotice('')}>{notice}</div>}
            <div className="table-scroll">
              <table className="table mapping-table mo-table">
                <thead>
                  <tr><th>Metaobject</th><th>Fields</th><th>Entries and product link</th><th>Why</th><th aria-label="Decision" /></tr>
                </thead>
                <tbody>
                  {data.definitions.length === 0 && <tr><td colSpan={5} className="empty">No metaobject suggestions for this file.</td></tr>}
                  {data.definitions.map((d) => (
                    <tr key={d.id} className={d.status === 'APPROVED' ? 'row-approved' : d.status === 'EXCLUDED' ? 'row-excluded' : ''}>
                      <td>
                        <strong>{d.name}</strong>
                        <div><code className="colname">{d.type}</code></div>
                        <div className="small muted"><span className="badge">{KIND_LABELS[d.kind]}</span></div>
                        <button className="btn btn-sm edit-btn" disabled={busy || !catalog.data} onClick={() => { update.reset(); setEditingId(d.id) }}>Edit definition</button>
                      </td>
                      <td>
                        <ul className="mo-fields">
                          {d.fields.map((f) => (
                            <li key={f.key}>
                              <code>{f.key}</code> · {typeLabel(f.type)}{f.key === d.displayField && <span className="badge">name</span>}
                              <div className="small muted">{fromLabel(d, f.from)}</div>
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td>
                        <div>{d.entryCount.toLocaleString()} {d.entryCount === 1 ? 'entry' : 'entries'}</div>
                        <div className="samples">
                          {d.sampleEntries.slice(0, 3).map((e) => <div key={e.handle} className="sample" title={show(e.display)}>{show(e.display)}</div>)}
                        </div>
                        <button className="btn btn-sm edit-btn" onClick={() => setEntriesId(d.id)}>View entries</button>
                        {d.reference ? (
                          <>
                            <div className="small muted mo-link">Products point at an entry through</div>
                            <div><code className="colname">{d.reference.metafield}</code></div>
                            <div className="small muted">
                              <span className="badge">{d.reference.ownerType === 'VARIANT' ? 'Variant' : 'Product'}</span>{' '}
                              {d.list ? 'List of references' : 'One reference'} · {d.reference.rows.toLocaleString()} rows
                            </div>
                            {d.absorbedSources.length > 0 && (
                              <div className="small muted">Replaces the plain metafields of {d.absorbedSources.map((s) => <code key={s} className="chip">{s}</code>)}</div>
                            )}
                          </>
                        ) : null}
                      </td>
                      <td className="why">
                        <span className={`badge conf-${d.confidence}`}>{d.confidence}</span>
                        <div className="small muted">{d.reason}</div>
                        {d.truncated && <div className="small warn-text">⚠ More than 5,000 different entries.</div>}
                        {d.conflict && <div className="small error-text">✕ {d.conflict}</div>}
                      </td>
                      <td className="actions">
                        {d.status === 'APPROVED' && <span className="approved-tag">✓ Approved</span>}
                        {d.status === 'EXCLUDED' && <span className="muted">Excluded</span>}
                        {d.status === 'SUGGESTED' && (
                          <button className="btn btn-sm" disabled={busy || !!d.conflict} title={d.conflict ?? 'Create this metaobject in the import package'}
                            onClick={() => update.mutate({ moId: d.id, patch: { status: 'APPROVED' } })}>Approve</button>
                        )}
                        {d.status !== 'EXCLUDED' ? (
                          <button className="btn btn-sm" disabled={busy} onClick={() => update.mutate({ moId: d.id, patch: { status: 'EXCLUDED' } })}>Exclude</button>
                        ) : (
                          <button className="btn btn-sm" disabled={busy} onClick={() => update.mutate({ moId: d.id, patch: { status: 'SUGGESTED' } })}>Restore</button>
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
        <MetaobjectFormModal
          key={editing.id}
          definition={editing}
          types={catalog.data.types}
          busy={update.isPending}
          error={update.error?.message}
          onSave={(patch) => update.mutate({ moId: editing.id, patch })}
          onClose={() => { setEditingId(null); update.reset() }}
        />
      )}
      {viewing && <MetaobjectEntriesModal projectId={id} fileId={fileId} definition={viewing} onClose={() => setEntriesId(null)} />}
      {resetting && (
        <ConfirmDialog
          title="Reset metaobject suggestions?"
          message="Every metaobject decision for this file (approved, excluded and edited) will be discarded and suggested again from scratch."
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
