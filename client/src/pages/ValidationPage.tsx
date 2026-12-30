import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { filesApi } from '../api/files'
import { mappingApi } from '../api/mapping'
import { metafieldsApi } from '../api/metafields'
import { packageApi } from '../api/package'
import { projectsApi } from '../api/projects'
import type { RuleSummary } from '../types'

/** Where the user can fix what a rule found. */
const IN_MAPPING = new Set(['NO_TITLE_MAPPING', 'MAPPING_UNAPPROVED', 'UNASSIGNED_WITH_DATA', 'NO_VENDOR', 'NO_PRODUCT_TYPE'])
const IN_ATTRIBUTES = new Set([
  'METAFIELD_KEY_INVALID', 'METAFIELD_RESERVED', 'METAFIELD_DUPLICATE_KEY', 'METAFIELD_UNREVIEWED', 'METAFIELD_INVALID',
  'VARIANTS_WITHOUT_OPTIONS', 'TOO_MANY_OPTIONS', 'DUPLICATE_OPTION_NAME', 'VARIANT_OPTION_MISSING', 'DUPLICATE_VARIANT', 'METAOBJECT_LINK_UNAPPROVED',
])
const IN_METAOBJECTS = new Set(['METAOBJECT_UNREVIEWED', 'METAOBJECT_NEAR_DUPLICATES', 'METAOBJECT_ENTRY_MISSING'])

function fixLink(code: string, base: string): { to: string; label: string } | null {
  if (IN_MAPPING.has(code)) return { to: `${base}/mapping`, label: 'Open field mapping' }
  if (IN_ATTRIBUTES.has(code)) return { to: `${base}/metafields`, label: 'Open attributes' }
  if (IN_METAOBJECTS.has(code)) return { to: `${base}/metaobjects`, label: 'Open metaobjects' }
  return null
}

function Examples({ projectId, fileId, rule }: { projectId: string; fileId: string; rule: RuleSummary }) {
  const [limit, setLimit] = useState(10)
  const q = useQuery({ queryKey: ['issues', projectId, fileId, rule.code, limit], queryFn: () => packageApi.issues(projectId, fileId, rule.code, 0, limit) })
  if (q.error) return <div className="banner banner-error">{q.error.message}</div>
  if (!q.data) return <div className="small muted pad">Loading…</div>
  return (
    <div className="examples">
      <ul className="issues">
        {q.data.items.map((i, n) => (
          <li key={n} className={`issue issue-${i.level}`}>
            {i.message}
            <div className="small muted">
              {i.row ? `row ${i.row}` : ''}{i.handle ? `${i.row ? ' · ' : ''}${i.handle}` : ''}{i.sku ? ` · ${i.sku}` : ''}
            </div>
          </li>
        ))}
      </ul>
      <div className="small muted pad">
        Showing {q.data.items.length} of {rule.count.toLocaleString()}
        {q.data.total < rule.count ? ` (the first ${q.data.total} are stored)` : ''}
        {q.data.items.length < q.data.total && <> · <button className="link-btn" onClick={() => setLimit(limit + 40)}>show more</button></>}
      </div>
    </div>
  )
}

export default function ValidationPage() {
  const { id = '', fileId = '' } = useParams()
  const qc = useQueryClient()
  const key = ['validation', id, fileId]
  const base = `/projects/${id}/files/${fileId}`
  const [open, setOpen] = useState<string | null>(null)
  const [imageBase, setImageBase] = useState<string | null>(null)

  const project = useQuery({ queryKey: ['project', id], queryFn: () => projectsApi.get(id) })
  const files = useQuery({ queryKey: ['files', id], queryFn: () => filesApi.list(id) })
  const query = useQuery({ queryKey: key, queryFn: () => packageApi.validation(id, fileId) })

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['project', id] })
    qc.invalidateQueries({ queryKey: ['issues', id, fileId] })
    qc.invalidateQueries({ queryKey: ['products', id, fileId] })
    qc.invalidateQueries({ queryKey: ['package', id, fileId] })
  }
  const run = useMutation({
    mutationFn: () => packageApi.validate(id, fileId),
    onSuccess: (data) => { qc.setQueryData(key, data); refresh() },
  })
  // One click for "I accept what the app suggested": approves the mapping and attribute suggestions (never the
  // metaobjects, which are optional), then validates again. Clashing rows are skipped by the server.
  const approveAll = useMutation({
    mutationFn: async () => {
      await mappingApi.approve(id, fileId, 'low')
      const mf = await metafieldsApi.get(id, fileId)
      const ids = mf.definitions.filter((d) => d.status === 'SUGGESTED' && !d.conflict).map((d) => d.id)
      if (ids.length > 0) await metafieldsApi.bulk(id, fileId, 'approve', ids)
      return packageApi.validate(id, fileId)
    },
    onSuccess: (data) => { qc.setQueryData(key, data); refresh(); qc.invalidateQueries({ queryKey: ['mapping', id, fileId] }); qc.invalidateQueries({ queryKey: ['metafields', id, fileId] }) },
  })
  // Saving the image address changes the products, so validate again right away.
  const saveBase = useMutation({
    mutationFn: async (v: string | null) => {
      await packageApi.setImageBaseUrl(id, fileId, v)
      return packageApi.validate(id, fileId)
    },
    onSuccess: (data) => { setImageBase(null); qc.setQueryData(key, data); refresh() },
  })

  const data = query.data
  const runData = data?.run ?? null
  const fileName = files.data?.find((f) => f.id === fileId)?.originalName ?? 'File'
  const baseValue = imageBase ?? data?.settings.imageBaseUrl ?? ''
  const error = query.error ?? run.error ?? approveAll.error
  const leftOut = runData?.rules.find((r) => r.code === 'PRODUCT_SKIPPED')?.count ?? 0

  return (
    <>
      <div className="crumbs">
        <Link to="/projects">Projects</Link> / <Link to={`/projects/${id}`}>{project.data?.name ?? 'Project'}</Link> / Validation
      </div>
      <div className="page-head">
        <div>
          <h1>Validation</h1>
          <p className="muted">{fileName} · checks the products that will be imported · nothing is sent to Shopify</p>
        </div>
        <div className="row">
          <Link className="btn" to={`${base}/metaobjects`}>Back to metaobjects</Link>
          <button
            className="btn" onClick={() => approveAll.mutate()} disabled={approveAll.isPending || run.isPending || !data}
            title="Approve every field mapping and attribute suggestion, then validate again"
          >
            {approveAll.isPending ? 'Approving…' : 'Approve all suggestions'}
          </button>
          <button className="btn btn-primary" onClick={() => run.mutate()} disabled={run.isPending || approveAll.isPending || !data}>
            {run.isPending ? 'Validating…' : runData ? 'Validate again' : 'Run validation'}
          </button>
        </div>
      </div>

      {error && <div className="banner banner-error">{error.message}</div>}
      {query.isPending && !query.error && <div className="card empty"><p>Loading…</p></div>}

      {data && (
        <>
          {runData?.stale && (
            <div className="banner banner-warn">Your data or decisions changed after this validation. Validate again to see where things stand.</div>
          )}

          <div className="card">
            <div className="card-head"><h2>Product images</h2></div>
            <div className="pad">
              <p className="small">
                Magento exports hold short image paths such as <code>/1/3/photo.jpg</code>. Enter your <strong>Magento store address</strong>{' '}
                (for example <code>https://www.yourstore.com</code>) and each path is completed with <code>/media/catalog/product</code>. The package then
                carries full image links, and Matrixify downloads the pictures into Shopify when you import. Enter the full media address instead if your media
                folder is different. {data.settings.imageBaseUrl ? '' : <strong>Without it the products are packaged without images.</strong>}
              </p>
              <div className="row">
                <input
                  className="search" type="url" placeholder="https://www.yourstore.com"
                  value={baseValue} onChange={(e) => setImageBase(e.target.value)} aria-label="Image base URL"
                />
                <button
                  className="btn" disabled={saveBase.isPending || imageBase === null || imageBase === (data.settings.imageBaseUrl ?? '')}
                  onClick={() => saveBase.mutate(imageBase!.trim() === '' ? null : imageBase!.trim())}
                >
                  Save
                </button>
              </div>
              {saveBase.error && <div className="small error-text">{saveBase.error.message}</div>}
            </div>
          </div>

          {!runData && !run.isPending && (
            <div className="card empty"><p>This file has not been validated yet.</p><button className="btn btn-primary" onClick={() => run.mutate()}>Run validation</button></div>
          )}

          {runData && (
            <>
              <div className="cards">
                <div className="card stat"><div className="stat-value">{leftOut.toLocaleString()}</div><div className="stat-label">Products left out (Shopify would reject them)</div></div>
                <div className="card stat"><div className="stat-value">{runData.warnings.toLocaleString()}</div><div className="stat-label">Warnings</div></div>
                <div className="card stat"><div className="stat-value">{runData.infos.toLocaleString()}</div><div className="stat-label">Notes</div></div>
                <div className="card stat"><div className="stat-value">{runData.products.toLocaleString()}</div><div className="stat-label">Products · {runData.variants.toLocaleString()} variants</div></div>
              </div>

              {!runData.stale && (
                <div className="banner banner-ok">
                  Nothing blocks the package. Products and values Shopify would reject are left out and listed below; nothing is made up.{' '}
                  <Link to={`${base}/package`}>Continue to preview and package →</Link>
                </div>
              )}

              <div className="card">
                <div className="table-scroll">
                  <table className="table">
                    <thead><tr><th>Check</th><th>Found</th><th aria-label="Actions" /></tr></thead>
                    <tbody>
                      {runData.rules.length === 0 && <tr><td colSpan={3} className="empty">Nothing to report.</td></tr>}
                      {runData.rules.map((r) => {
                        const fix = fixLink(r.code, base)
                        const isOpen = open === r.code
                        return (
                          <tr key={r.code}>
                            <td>
                              <span className={`issue issue-${r.level}`}><span className="issue-tag">{r.level}</span></span> {r.title}
                              {isOpen && <Examples projectId={id} fileId={fileId} rule={r} />}
                            </td>
                            <td>{r.count.toLocaleString()}</td>
                            <td className="actions">
                              <button className="btn btn-sm" onClick={() => setOpen(isOpen ? null : r.code)}>{isOpen ? 'Hide' : 'Show examples'}</button>
                              {fix && <Link className="btn btn-sm btn-primary-outline" to={fix.to}>{fix.label}</Link>}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </>
  )
}
