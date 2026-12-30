import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { filesApi } from '../api/files'
import { packageApi } from '../api/package'
import { projectsApi } from '../api/projects'
import type { DraftMetafield, DraftProduct } from '../types'

const PAGE = 20
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const mfValue = (m: DraftMetafield) => (m.ref ? `→ ${m.ref.type}: ${m.ref.handles.join(', ') || '—'}` : m.value ?? '—')

function ProductRow({ p }: { p: DraftProduct }) {
  const [open, setOpen] = useState(false)
  const prices = p.variants.map((v) => Number(v.price ?? 0))
  const range = prices.length === 0 ? '—' : Math.min(...prices) === Math.max(...prices) ? Math.min(...prices).toFixed(2) : `${Math.min(...prices).toFixed(2)} – ${Math.max(...prices).toFixed(2)}`
  const metafields = [...p.metafields, ...p.variants.flatMap((v) => v.metafields)]
  return (
    <>
      <tr>
        <td>
          <button className="link-btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? '▾' : '▸'} {p.title ?? <em>No title</em>}</button>
          <div className="small muted"><code>{p.handle}</code>{p.handleGenerated ? ' (generated)' : ''}</div>
        </td>
        <td>{p.vendor ?? '—'}</td>
        <td>{p.variants.length}</td>
        <td>{range}</td>
        <td>{p.media.length}</td>
        <td>{p.tags.length > 0 ? p.tags.slice(0, 3).map((t) => <span key={t} className="badge chip">{t}</span>) : '—'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="product-detail">
            {p.optionNames.length > 0 && <div className="small"><strong>Options:</strong> {p.optionNames.join(', ')}</div>}
            {p.collections.length > 0 && <div className="small"><strong>Collections:</strong> {p.collections.join(' · ')}</div>}
            {p.productType && <div className="small"><strong>Type:</strong> {p.productType}</div>}
            <table className="table">
              <thead><tr><th>SKU</th>{p.optionNames.map((n) => <th key={n}>{n}</th>)}<th>Price</th><th>Compare at</th><th>Stock</th></tr></thead>
              <tbody>
                {p.variants.map((v, i) => (
                  <tr key={i}>
                    <td>{v.sku ?? '—'}</td>
                    {p.optionNames.map((n, j) => <td key={n}>{v.options[j] || '—'}</td>)}
                    <td>{v.price ?? '—'}</td><td>{v.compareAtPrice ?? '—'}</td><td>{v.inventoryQuantity ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {metafields.length > 0 && (
              <div className="small">
                <strong>Metafields:</strong>{' '}
                {metafields.map((m, i) => <span key={i} className={`chip ${m.problem ? 'error-text' : ''}`} title={m.problem}><code>{m.namespace}.{m.key}</code> {mfValue(m)}</span>)}
              </div>
            )}
            {p.media.length > 0 && <div className="small muted">Images: {p.media.slice(0, 3).map((m) => m.src).join(' · ')}{p.media.length > 3 ? ` … +${p.media.length - 3}` : ''}</div>}
          </td>
        </tr>
      )}
    </>
  )
}

export default function PackagePage() {
  const { id = '', fileId = '' } = useParams()
  const qc = useQueryClient()
  const base = `/projects/${id}/files/${fileId}`
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => { setTerm(search); setOffset(0) }, 300)
    return () => clearTimeout(t)
  }, [search])

  const project = useQuery({ queryKey: ['project', id], queryFn: () => projectsApi.get(id) })
  const files = useQuery({ queryKey: ['files', id], queryFn: () => filesApi.list(id) })
  const validation = useQuery({ queryKey: ['validation', id, fileId], queryFn: () => packageApi.validation(id, fileId) })
  const products = useQuery({
    queryKey: ['products', id, fileId, term, offset],
    queryFn: () => packageApi.products(id, fileId, term, offset, PAGE),
    placeholderData: keepPreviousData,
  })
  const pkg = useQuery({ queryKey: ['package', id, fileId], queryFn: () => packageApi.get(id, fileId) })

  const generate = useMutation({
    mutationFn: () => packageApi.generate(id, fileId),
    onSuccess: (data) => { qc.setQueryData(['package', id, fileId], data); qc.invalidateQueries({ queryKey: ['project', id] }) },
  })

  // One click: skip what Shopify would reject, validate, and build the files.
  const shopifyReady = useMutation({
    mutationFn: async () => {
      if (!validation.data?.settings.testMode) await packageApi.setTestMode(id, fileId, true)
      await packageApi.validate(id, fileId)
      return packageApi.generate(id, fileId)
    },
    onSuccess: (data) => {
      qc.setQueryData(['package', id, fileId], data)
      qc.invalidateQueries({ queryKey: ['project', id] })
      qc.invalidateQueries({ queryKey: ['validation', id, fileId] })
      qc.invalidateQueries({ queryKey: ['products', id, fileId] })
    },
  })

  const run = validation.data?.run ?? null
  const info = pkg.data?.package ?? null
  const fileName = files.data?.find((f) => f.id === fileId)?.originalName ?? 'File'
  const blocker = !run ? 'Validate this file first.' : run.stale ? 'Your data or decisions changed. Validate again first.' : run.errors > 0 ? `${run.errors.toLocaleString()} validation error(s) must be fixed first.` : null
  const data = products.data
  const last = data ? Math.min(offset + PAGE, data.total) : 0

  return (
    <>
      <div className="crumbs">
        <Link to="/projects">Projects</Link> / <Link to={`/projects/${id}`}>{project.data?.name ?? 'Project'}</Link> / Preview and package
      </div>
      <div className="page-head">
        <div>
          <h1>Preview and package</h1>
          <p className="muted">{fileName} · what will be imported, and the files that carry it · nothing is sent to Shopify</p>
        </div>
        <div className="row"><Link className="btn" to={`${base}/validation`}>Back to validation</Link></div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Import package</h2></div>
        <div className="pad">
          {blocker && <div className="banner banner-warn" style={{ margin: '0 0 12px' }}>{blocker} <Link to={`${base}/validation`}>Open validation</Link></div>}
          {info?.stale && <div className="banner banner-warn" style={{ margin: '0 0 12px' }}>This package was built before your latest changes. Validate and generate it again.</div>}
          {(generate.error || shopifyReady.error) && <div className="banner banner-error" style={{ margin: '0 0 12px' }}>{(generate.error ?? shopifyReady.error)!.message}</div>}
          <div className="row">
            <button
              className="btn btn-primary" disabled={shopifyReady.isPending || generate.isPending} onClick={() => shopifyReady.mutate()}
              title="Leaves out every product, variant, image and value Shopify would reject, then builds the files"
            >
              {shopifyReady.isPending ? 'Building…' : 'Build Shopify-ready CSV (skip invalid)'}
            </button>
            <button className="btn" disabled={!!blocker || generate.isPending || shopifyReady.isPending} onClick={() => generate.mutate()}>
              {generate.isPending ? 'Generating…' : info ? 'Generate again' : 'Generate package'}
            </button>
            {info && <a className="btn btn-primary-outline" href={packageApi.downloadUrl(id, fileId)}>Download all (.zip)</a>}
          </div>
          {info && (
            <>
              <p className="small muted">
                Generated {new Date(info.createdAt).toLocaleString()} · {info.counts.products?.toLocaleString()} products · {info.counts.variants?.toLocaleString()} variants ·{' '}
                {info.counts.images?.toLocaleString()} images · {info.counts.metafieldDefinitions} metafield definitions · {info.counts.metaobjectTypes} metaobject types ({info.counts.metaobjectEntries?.toLocaleString()} entries) · {info.warnings.toLocaleString()} warnings
              </p>
              <table className="table">
                <thead><tr><th>File</th><th>What it is</th><th>Size</th></tr></thead>
                <tbody>
                  {info.files.map((f) => (
                    <tr key={f.name}>
                      <td><a href={packageApi.downloadUrl(id, fileId, f.name)}>{f.name}</a></td>
                      <td className="small">{f.description}</td>
                      <td>{size(f.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Product preview</h2>
          {data && <span className="muted small">{data.stats.products.toLocaleString()} products · {data.stats.variants.toLocaleString()} variants · built from {data.stats.rowsRead.toLocaleString()} rows</span>}
        </div>
        <div className="toolbar">
          <input className="search" placeholder="Search by title, handle, SKU or vendor" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search products" />
        </div>
        {products.error && <div className="banner banner-error">{products.error.message}</div>}
        {products.isPending && !products.error && <div className="empty"><p>Building the preview… large files can take a few seconds the first time.</p></div>}
        {data && (
          <>
            {data.stats.skippedStoreView + data.stats.orphanVariants + data.stats.skippedType.reduce((n, t) => n + t.count, 0) > 0 && (
              <p className="small muted pad">
                {data.stats.skippedStoreView > 0 && `${data.stats.skippedStoreView.toLocaleString()} store-view row(s) skipped. `}
                {data.stats.skippedType.map((t) => `${t.count.toLocaleString()} "${t.type}" row(s) skipped. `)}
                {data.stats.orphanVariants > 0 && `${data.stats.orphanVariants.toLocaleString()} variant(s) without a parent became products.`}
              </p>
            )}
            <div className="table-scroll">
              <table className="table">
                <thead><tr><th>Product</th><th>Vendor</th><th>Variants</th><th>Price</th><th>Images</th><th>Tags</th></tr></thead>
                <tbody>
                  {data.items.length === 0 && <tr><td colSpan={6} className="empty">No products{term ? ' match your search' : ''}.</td></tr>}
                  {data.items.map((p) => <ProductRow key={p.key} p={p} />)}
                </tbody>
              </table>
            </div>
            <div className="pager">
              <span className="small muted">{data.total === 0 ? '0' : `${offset + 1}–${last}`} of {data.total.toLocaleString()}</span>
              <span className="row">
                <button className="btn btn-sm" disabled={offset === 0 || products.isFetching} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
                <button className="btn btn-sm" disabled={last >= data.total || products.isFetching} onClick={() => setOffset(offset + PAGE)}>Next</button>
              </span>
            </div>
          </>
        )}
      </div>
    </>
  )
}
