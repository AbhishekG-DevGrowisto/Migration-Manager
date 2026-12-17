import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { filesApi } from '../api/files'
import type { SourceFile } from '../types'
import Modal from './Modal'

const PAGE_SIZE = 50

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

export default function FilePreviewModal({ file, onClose }: { file: SourceFile; onClose: () => void }) {
  const qc = useQueryClient()
  const [offset, setOffset] = useState(0)

  const preview = useQuery({
    queryKey: ['preview', file.id, file.selectedSheet, offset],
    queryFn: () => filesApi.preview(file.projectId, file.id, offset, PAGE_SIZE),
  })

  const reparse = useMutation({
    mutationFn: (sheet: string) => filesApi.reparse(file.projectId, file.id, sheet),
    onSuccess: () => {
      setOffset(0)
      qc.invalidateQueries({ queryKey: ['files', file.projectId] })
    },
  })

  const total = preview.data?.total ?? file.rowCount
  const end = Math.min(offset + PAGE_SIZE, total)

  return (
    <Modal
      wide
      title={file.originalName}
      onClose={onClose}
      footer={
        <>
          <span className="muted pager-info">
            {total === 0 ? 'No rows' : `Rows ${offset + 1}–${end} of ${total}`}
          </span>
          <button className="btn" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</button>
          <button className="btn" disabled={end >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </>
      }
    >
      {file.sheets && file.sheets.length > 1 && (
        <label className="sheet-picker">
          Sheet
          <select
            value={file.selectedSheet ?? ''}
            disabled={reparse.isPending}
            onChange={(e) => reparse.mutate(e.target.value)}
          >
            {file.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      )}
      {reparse.isError && <div className="banner banner-error">{reparse.error.message}</div>}
      {file.warnings.map((w) => <div key={w} className="banner banner-warn">{w}</div>)}
      {preview.isError && <div className="banner banner-error">{preview.error.message}</div>}
      {preview.isPending && <p className="muted">Loading…</p>}
      {preview.data && (
        <div className="table-scroll">
          <table className="table preview-table">
            <thead>
              <tr>
                <th>#</th>
                {preview.data.columns.map((c) => <th key={c}>{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {preview.data.rows.map((row, i) => (
                <tr key={offset + i}>
                  <td className="muted">{offset + i + 1}</td>
                  {preview.data.columns.map((c) => {
                    const text = formatCell(row[c])
                    return <td key={c} title={text} className="cell">{text}</td>
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
