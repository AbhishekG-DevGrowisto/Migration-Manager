import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { filesApi } from '../api/files'
import { mappingApi } from '../api/mapping'
import { projectsApi } from '../api/projects'
import ConfirmDialog from '../components/ConfirmDialog'
import type { Confidence, FieldCatalog, MappingColumn, MappingResponse, TargetType } from '../types'

const PLATFORM_LABELS = { magento: 'Magento 2 export', shopify: 'Shopify product CSV', woocommerce: 'WooCommerce export', unknown: 'Unknown / generic file' }
const FILTERS = [
  ['all', 'All columns'],
  ['review', 'Needs review'],
  ['shopify', 'Mapped to Shopify'],
  ['metafield', 'Metafield'],
  ['ignore', 'Ignored'],
  ['unassigned', 'Unassigned'],
] as const
type Filter = (typeof FILTERS)[number][0]

const encode = (c: MappingColumn) => (c.mapping.targetType === 'shopify' ? `shopify:${c.mapping.targetField}` : c.mapping.targetType)

function Destination({
  column,
  catalog,
  onChange,
  busy,
}: {
  column: MappingColumn
  catalog: FieldCatalog | undefined
  onChange: (type: TargetType, field: string | null, config?: Record<string, string> | null) => void
  busy: boolean
}) {
  const m = column.mapping
  const isOptionValue = m.targetType === 'shopify' && /^option\.\d\.value$/.test(m.targetField ?? '')
  const [optionName, setOptionName] = useState(m.config?.optionName ?? column.name)

  return (
    <div className="dest">
      <select
        aria-label={`Destination for ${column.name}`}
        value={encode(column)}
        disabled={busy || !catalog}
        onChange={(e) => {
          const v = e.target.value
          if (v.startsWith('shopify:')) {
            const field = v.slice(8)
            onChange('shopify', field, /^option\.\d\.value$/.test(field) ? { optionName: column.name } : null)
          } else onChange(v as TargetType, null)
        }}
      >
        <option value="unassigned">— Unassigned (decide later)</option>
        <option value="ignore">Ignore this column</option>
        <option value="metafield">Keep as a metafield</option>
        {catalog?.levels.map((lvl) => (
          <optgroup key={lvl.id} label={lvl.label}>
            {catalog.fields
              .filter((f) => f.level === lvl.id)
              .map((f) => (
                <option key={f.id} value={`shopify:${f.id}`}>{f.label}{f.required ? ' *' : ''}</option>
              ))}
          </optgroup>
        ))}
      </select>
      {isOptionValue && (
        <label className="option-name">
          Option name
          <input
            value={optionName}
            maxLength={100}
            onChange={(e) => setOptionName(e.target.value)}
            onBlur={() => optionName.trim() && optionName !== (m.config?.optionName ?? column.name) && onChange('shopify', m.targetField, { optionName: optionName.trim() })}
          />
        </label>
      )}
    </div>
  )
}

export default function MappingPage() {
  const { id = '', fileId = '' } = useParams()
  const qc = useQueryClient()
  const key = ['mapping', id, fileId]
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState('')

  const project = useQuery({ queryKey: ['project', id], queryFn: () => projectsApi.get(id) })
  const files = useQuery({ queryKey: ['files', id], queryFn: () => filesApi.list(id) })
  const catalog = useQuery({ queryKey: ['shopify-fields'], queryFn: mappingApi.fields, staleTime: Infinity })
  const mapping = useQuery({ queryKey: key, queryFn: () => mappingApi.get(id, fileId) })

  const set = (data: MappingResponse) => qc.setQueryData(key, data)
  const afterWrite = () => {
    qc.invalidateQueries({ queryKey: ['project', id] })
    qc.invalidateQueries({ queryKey: ['projects'] })
  }

  const update = useMutation({
    mutationFn: (d: Parameters<typeof mappingApi.update>[2]) => mappingApi.update(id, fileId, d),
    onSuccess: (data) => { set(data); afterWrite() },
  })
  const approve = useMutation({
    mutationFn: (c: Confidence) => mappingApi.approve(id, fileId, c),
    onSuccess: (r) => { set(r.mapping); setNotice(`${r.approved} suggestion(s) approved.`); afterWrite() },
  })
  // accepting a suggestion as it is keeps its original confidence and reason
  const approveOne = useMutation({
    mutationFn: (column: string) => mappingApi.approve(id, fileId, 'low', [column]),
    onSuccess: (r) => { set(r.mapping); afterWrite() },
  })
  const reset = useMutation({
    mutationFn: () => mappingApi.reset(id, fileId),
    onSuccess: (data) => { set(data); setResetting(false); setNotice('Suggestions regenerated.') },
  })
  const refresh = useMutation({
    mutationFn: () => mappingApi.refresh(id, fileId),
    onSuccess: (data) => { set(data); setNotice('Column statistics recalculated.') },
  })

  const fileName = files.data?.find((f) => f.id === fileId)?.originalName ?? 'File'
  const data = mapping.data

  const visible = useMemo(() => {
    if (!data) return []
    const term = search.trim().toLowerCase()
    return data.columns.filter((c) => {
      if (term && !c.name.toLowerCase().includes(term)) return false
      switch (filter) {
        case 'review': return c.mapping.status !== 'APPROVED'
        case 'all': return true
        default: return c.mapping.targetType === filter
      }
    })
  }, [data, filter, search])

  const highPending = data?.columns.filter((c) => c.mapping.status === 'SUGGESTED' && c.mapping.targetType !== 'unassigned' && c.mapping.confidence === 'high').length ?? 0
  const anyPending = data?.columns.filter((c) => c.mapping.status === 'SUGGESTED' && c.mapping.targetType !== 'unassigned').length ?? 0
  const busy = update.isPending || approve.isPending || approveOne.isPending || reset.isPending || refresh.isPending
  const error = mapping.error ?? update.error ?? approve.error ?? approveOne.error ?? reset.error ?? refresh.error

  return (
    <>
      <div className="crumbs">
        <Link to="/projects">Projects</Link> / <Link to={`/projects/${id}`}>{project.data?.name ?? 'Project'}</Link> / Field mapping
      </div>
      <div className="page-head">
        <div>
          <h1>Field mapping</h1>
          <p className="muted">{fileName}{data ? ` · ${data.analysis.rowCount.toLocaleString()} rows · ${data.columns.length} columns` : ''}</p>
        </div>
        <div className="row">
          <button className="btn" onClick={() => refresh.mutate()} disabled={busy || !data}>Re-analyse</button>
          <Link className="btn btn-primary-outline" to={`/projects/${id}/files/${fileId}/metafields`}>Next: metafields →</Link>
          <button className="btn btn-danger-outline" onClick={() => setResetting(true)} disabled={busy || !data}>Reset suggestions</button>
        </div>
      </div>

      {error && <div className="banner banner-error">{error.message}</div>}
      {mapping.isPending && !mapping.error && (
        <div className="card empty">
          <p>Analysing columns… large files can take a few seconds the first time.</p>
        </div>
      )}

      {data && (
        <>
          <div className="cards">
            <div className="card stat"><div className="stat-value">{data.summary.approved}<span className="of"> / {data.summary.total}</span></div><div className="stat-label">Approved</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.shopify}</div><div className="stat-label">To Shopify fields</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.metafield}</div><div className="stat-label">Metafields</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.ignored}</div><div className="stat-label">Ignored</div></div>
            <div className="card stat"><div className="stat-value">{data.summary.unassigned}</div><div className="stat-label">Unassigned</div></div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-head"><h2>What we found</h2></div>
              <div className="pad">
                <p className="profile-line"><strong>{PLATFORM_LABELS[data.profile.platform]}</strong>
                  {data.profile.platformEvidence.length > 0 && <span className="muted small"> · matched on {data.profile.platformEvidence.slice(0, 5).join(', ')}</span>}
                </p>
                {data.profile.keyColumn && (
                  <p className="small muted">Product key: <code>{data.profile.keyColumn.column}</code> ({data.profile.keyColumn.field})</p>
                )}
                {data.profile.signals.length > 0 ? (
                  <ul className="signals">{data.profile.signals.map((s) => <li key={s}>{s}</li>)}</ul>
                ) : (
                  <p className="muted small">One row per product, no variant structure detected.</p>
                )}
                {data.analysis.duplicateColumns.length > 0 && (
                  <p className="small muted">Identical columns: {data.analysis.duplicateColumns.map((g) => g.join(' = ')).join('; ')}</p>
                )}
              </div>
            </div>
            <div className="card">
              <div className="card-head"><h2>Mapping health</h2></div>
              <ul className="issues">
                {data.issues.length === 0 && <li className="issue issue-info">No problems found.</li>}
                {data.issues.map((i) => (
                  <li key={i.code + (i.columns?.join() ?? '')} className={`issue issue-${i.level}`}>
                    <span className="issue-tag">{i.level}</span> {i.message}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="card">
            <div className="toolbar">
              <input className="search" placeholder="Search columns…" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Filter columns">
                {FILTERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
              <button className="btn btn-primary" disabled={busy || highPending === 0} onClick={() => approve.mutate('high')}>
                Approve high-confidence ({highPending})
              </button>
              <button className="btn" disabled={busy || anyPending === 0} onClick={() => approve.mutate('low')}>
                Approve all suggestions ({anyPending})
              </button>
            </div>
            {notice && <div className="banner banner-ok" onClick={() => setNotice('')}>{notice}</div>}

            <div className="table-scroll">
              <table className="table mapping-table">
                <thead>
                  <tr><th>Source column</th><th>Sample values</th><th>Destination</th><th>Why</th><th aria-label="Status" /></tr>
                </thead>
                <tbody>
                  {visible.length === 0 && <tr><td colSpan={5} className="empty">No columns match.</td></tr>}
                  {visible.map((c) => (
                    <tr key={c.name} className={c.mapping.status === 'APPROVED' ? 'row-approved' : ''}>
                      <td>
                        <code className="colname">{c.name}</code>
                        <div className="small muted">
                          <span className="badge">{c.type}</span>{' '}
                          {c.nonEmpty === 0 ? 'empty' : `${Math.round(c.fillRate * 100)}% filled`}
                          {c.nonEmpty > 0 && <> · {c.unique ? (c.distinctExact ? 'unique' : 'all different') : `${c.distinctExact ? '' : '~'}${c.distinct.toLocaleString()} distinct`}</>}
                        </div>
                      </td>
                      <td className="samples">
                        {c.samples.slice(0, 3).map((s) => <div key={s} className="sample" title={s}>{s}</div>)}
                        {c.samples.length === 0 && <span className="muted">—</span>}
                      </td>
                      <td>
                        <Destination
                          column={c}
                          catalog={catalog.data}
                          busy={update.isPending}
                          onChange={(type, field, config) => update.mutate({ column: c.name, targetType: type, targetField: field, config })}
                        />
                      </td>
                      <td className="why">
                        <span className={`badge conf-${c.mapping.confidence}`}>{c.mapping.confidence}</span>
                        <div className="small muted">{c.mapping.reason}</div>
                      </td>
                      <td className="actions">
                        {c.mapping.status === 'APPROVED' ? (
                          <span className="approved-tag">✓ Approved</span>
                        ) : (
                          <button
                            className="btn btn-sm"
                            disabled={busy || c.mapping.targetType === 'unassigned'}
                            title={c.mapping.targetType === 'unassigned' ? 'Choose a destination first' : 'Accept this suggestion'}
                            onClick={() => approveOne.mutate(c.name)}
                          >
                            Approve
                          </button>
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

      {resetting && (
        <ConfirmDialog
          title="Reset all suggestions?"
          message="Every decision you made for this file will be discarded and the suggestions regenerated from scratch."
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
