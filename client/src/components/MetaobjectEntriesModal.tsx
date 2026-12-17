import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { metaobjectsApi } from '../api/metaobjects'
import type { MetaobjectDef } from '../types'
import Modal from './Modal'

const PAGE = 50
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export default function MetaobjectEntriesModal({ projectId, fileId, definition: d, onClose }: { projectId: string; fileId: string; definition: MetaobjectDef; onClose: () => void }) {
  const [offset, setOffset] = useState(0)
  const q = useQuery({
    queryKey: ['metaobject-entries', projectId, fileId, d.id, offset],
    queryFn: () => metaobjectsApi.entries(projectId, fileId, d.id, offset, PAGE),
    placeholderData: keepPreviousData,
  })
  const data = q.data
  const last = data ? Math.min(offset + PAGE, data.available) : 0

  return (
    <Modal wide title={`Entries of ${d.name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {q.error && <div className="banner banner-error">{q.error.message}</div>}
      {q.isPending && <div className="empty"><p>Loading entries…</p></div>}
      {data && (
        <>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr><th>Handle</th>{data.fields.map((f) => <th key={f.key}>{f.name}</th>)}<th>Used by rows</th></tr>
              </thead>
              <tbody>
                {data.entries.length === 0 && <tr><td colSpan={data.fields.length + 2} className="empty">No entries.</td></tr>}
                {data.entries.map((e) => (
                  <tr key={e.handle}>
                    <td><code>{e.handle}</code></td>
                    {data.fields.map((f) => <td key={f.key}><div className="entry-cell" title={show(e.values[f.key])}>{show(e.values[f.key])}</div></td>)}
                    <td>{e.referencedBy.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span className="small muted">
              {data.available === 0 ? '0' : `${offset + 1}–${last}`} of {data.total.toLocaleString()} entries
              {data.available < data.total ? ` (the ${data.available.toLocaleString()} most used are listed here; all go into the package)` : ''}
            </span>
            <span className="row">
              <button className="btn btn-sm" disabled={offset === 0 || q.isFetching} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
              <button className="btn btn-sm" disabled={last >= data.available || q.isFetching} onClick={() => setOffset(offset + PAGE)}>Next</button>
            </span>
          </div>
        </>
      )}
    </Modal>
  )
}
