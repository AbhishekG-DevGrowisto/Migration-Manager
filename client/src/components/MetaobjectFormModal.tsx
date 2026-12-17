import { useState, type FormEvent } from 'react'
import type { MetaobjectPatch } from '../api/metaobjects'
import type { MetafieldType, MetaobjectDef, MetaobjectField } from '../types'
import Modal from './Modal'

const TYPE_RE = /^[a-z0-9_-]{3,255}$/
const KEY_RE = /^[a-z0-9_-]{2,64}$/
const CATEGORY_LABELS: Record<string, string> = {
  text: 'Text', number: 'Number', boolean: 'True / false', date: 'Date', measurement: 'Measurement', other: 'Other', reference: 'Reference',
}

interface Props {
  definition: MetaobjectDef
  types: MetafieldType[]
  busy: boolean
  error?: string
  onSave: (patch: MetaobjectPatch) => void
  onClose: () => void
}

interface Row extends MetaobjectField {
  /** stable React key; field keys are editable */
  rowId: number
}

export function fromLabel(d: Pick<MetaobjectDef, 'kind'>, from: string | null) {
  if (from === null) return 'Empty: fill in later'
  if (d.kind === 'values') return 'The value itself'
  if (d.kind === 'json') return `JSON property "${from}"`
  return `Attribute ${from}`
}

export default function MetaobjectFormModal({ definition: d, types, busy, error, onSave, onClose }: Props) {
  const [type, setType] = useState(d.type)
  const [name, setName] = useState(d.name)
  const [rows, setRows] = useState<Row[]>(() => d.fields.map((f, i) => ({ ...f, rowId: i })))
  const [displayRow, setDisplayRow] = useState(() => Math.max(0, d.fields.findIndex((f) => f.key === d.displayField)))
  const [nextId, setNextId] = useState(d.fields.length)

  // the field that identifies an entry cannot be removed
  const identifying = d.kind === 'values' ? 'value' : d.kind === 'group' ? d.reference?.source ?? null : null
  const categories = [...new Set(types.map((t) => t.category))]

  const keys = rows.map((r) => r.key.trim())
  const keyOk = (i: number) => KEY_RE.test(keys[i]) && keys.indexOf(keys[i]) === i
  const typeOk = TYPE_RE.test(type.trim())
  const display = rows.find((r) => r.rowId === displayRow)
  const valid = typeOk && name.trim() !== '' && rows.every((r, i) => keyOk(i) && r.name.trim() !== '') && !!display && display.from !== null

  const patch = (rowId: number, change: Partial<MetaobjectField>) => setRows((rs) => rs.map((r) => (r.rowId === rowId ? { ...r, ...change } : r)))
  const add = () => {
    let key = 'new_field'
    for (let i = 2; keys.includes(key); i++) key = `new_field_${i}`
    setRows((rs) => [...rs, { rowId: nextId, key, name: 'New field', type: 'single_line_text_field', from: null }])
    setNextId(nextId + 1)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || !display) return
    onSave({
      type: type.trim(),
      name: name.trim(),
      displayField: display.key.trim(),
      fields: rows.map((r) => ({ key: r.key.trim(), name: r.name.trim(), type: r.type, from: r.from })),
    })
  }

  return (
    <Modal
      wide
      title={`Metaobject definition: ${d.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" form="metaobject-form" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save and approve'}</button>
        </>
      }
    >
      <form id="metaobject-form" onSubmit={submit} className="form mo-form">
        {error && <div className="banner banner-error">{error}</div>}
        <div className="form-row">
          <label>
            Name shown in Shopify admin
            <input value={name} maxLength={255} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Type
            <input value={type} maxLength={255} onChange={(e) => setType(e.target.value)} aria-invalid={!typeOk} />
          </label>
        </div>
        <div className={`hint ${typeOk ? '' : 'error-text'}`}>
          {typeOk
            ? <>The type identifies this metaobject in Shopify: <code>{type.trim()}</code>. {d.entryCount.toLocaleString()} entries will be built from your data.</>
            : 'Type: 3–255 characters. Lowercase letters, digits, underscore and hyphen only.'}
        </div>

        <h3>Fields</h3>
        <div className="field-grid field-grid-head">
          <span>Key</span><span>Name</span><span>Type</span><span>Filled from</span><span />
        </div>
        {rows.map((r, i) => (
          <div className="field-grid" key={r.rowId}>
            <input value={r.key} maxLength={64} aria-label={`Key of field ${i + 1}`} aria-invalid={!keyOk(i)} onChange={(e) => patch(r.rowId, { key: e.target.value })} />
            <input value={r.name} maxLength={255} aria-label={`Name of field ${i + 1}`} aria-invalid={r.name.trim() === ''} onChange={(e) => patch(r.rowId, { name: e.target.value })} />
            <select value={r.type} aria-label={`Type of field ${i + 1}`} onChange={(e) => patch(r.rowId, { type: e.target.value })}>
              {categories.map((c) => (
                <optgroup key={c} label={CATEGORY_LABELS[c] ?? c}>
                  {types.filter((t) => t.category === c).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </optgroup>
              ))}
            </select>
            <span className="from">{fromLabel(d, r.from)}</span>
            <button
              type="button" className="btn btn-sm" disabled={rows.length === 1 || (r.from !== null && r.from === identifying)}
              title={r.from !== null && r.from === identifying ? 'This field identifies each entry and cannot be removed' : 'Remove this field'}
              onClick={() => { setRows((rs) => rs.filter((x) => x.rowId !== r.rowId)); if (displayRow === r.rowId) setDisplayRow(rows.find((x) => x.rowId !== r.rowId)!.rowId) }}
            >Remove</button>
          </div>
        ))}
        {!rows.every((_, i) => keyOk(i)) && <div className="hint error-text">Field keys: 2–64 characters, lowercase letters, digits, underscore or hyphen, each used once.</div>}
        <div><button type="button" className="btn btn-sm" onClick={add} disabled={rows.length >= 40}>Add an empty field</button></div>
        <div className="hint">An empty field (for example an image or a description) is created in the definition and left blank, so you can fill it in Shopify later.</div>

        <label>
          Field shown as the entry’s name
          <select value={displayRow} onChange={(e) => setDisplayRow(Number(e.target.value))}>
            {rows.map((r) => <option key={r.rowId} value={r.rowId} disabled={r.from === null}>{r.name.trim() || r.key}</option>)}
          </select>
        </label>
      </form>
    </Modal>
  )
}
