import { useState, type FormEvent } from 'react'
import type { DefinitionPatch } from '../api/metafields'
import type { Destination, MetafieldCatalog, MetafieldDef, OwnerType } from '../types'
import Modal from './Modal'

const CATEGORY_LABELS: Record<string, string> = {
  text: 'Text', number: 'Number', boolean: 'True / false', date: 'Date', measurement: 'Measurement', other: 'Other', reference: 'Reference',
}
const NAMESPACE_RE = /^[A-Za-z0-9_-]{3,255}$/
const KEY_RE = /^[A-Za-z0-9_-]{2,64}$/

const DESTINATION_HELP: Record<Destination, string> = {
  tag: 'Product organization → Tags. Good for badges and simple filters.',
  field: 'A standard field of the product or variant in Shopify admin.',
  option: 'Variants section: an option such as Size or Color (at most 3 per product).',
  metafield: 'Custom data with no standard field. Needs a definition (namespace, key, type).',
}

interface Props {
  definition: MetafieldDef
  catalog: MetafieldCatalog
  busy: boolean
  error?: string
  onSave: (patch: DefinitionPatch) => void
  onClose: () => void
}

export default function DefinitionFormModal({ definition: d, catalog, busy, error, onSave, onClose }: Props) {
  const [destination, setDestination] = useState<Destination>(d.destination)
  // tag
  // a fixed tag only makes sense for Yes/No values; anything else defaults to one tag per value
  const [tagMode, setTagMode] = useState<'flag' | 'value'>(
    d.config?.tagMode === 'value' || d.config?.tagMode === 'flag' ? d.config.tagMode : d.stats.type === 'boolean' ? 'flag' : 'value',
  )
  const [tag, setTag] = useState(d.config?.tag ?? d.name)
  const [prefix, setPrefix] = useState(d.config?.prefix ?? '')
  // field
  const [targetField, setTargetField] = useState(d.targetField ?? '')
  // option
  const [optionName, setOptionName] = useState(d.config?.optionName ?? d.name)
  // metafield
  const [ownerType, setOwnerType] = useState<OwnerType>(d.ownerType)
  const [namespace, setNamespace] = useState(d.namespace)
  const [key, setKey] = useState(d.key)
  const [name, setName] = useState(d.name)
  const [description, setDescription] = useState(d.description ?? '')
  const [type, setType] = useState(d.type)

  const nsOk = NAMESPACE_RE.test(namespace.trim())
  const keyOk = KEY_RE.test(key.trim())
  const tagOk = tagMode === 'value' ? !prefix.includes(',') : tag.trim() !== '' && !tag.includes(',')
  const valid =
    destination === 'metafield' ? nsOk && keyOk && name.trim() !== ''
    : destination === 'tag' ? tagOk
    : destination === 'field' ? targetField !== ''
    : optionName.trim() !== ''

  const categories = [...new Set(catalog.types.map((t) => t.category))]
  const chosenType = catalog.types.find((t) => t.id === type)
  const chosenField = catalog.fields.find((f) => f.id === targetField)
  const example = d.stats.samples.find((s) => !/^(no|false|0)$/i.test(s)) ?? d.stats.samples[0] ?? 'value'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    switch (destination) {
      case 'tag':
        onSave({ destination, config: tagMode === 'flag' ? { tagMode, tag: tag.trim() } : { tagMode, ...(prefix.trim() ? { prefix: prefix.trim() } : {}) } })
        break
      case 'field':
        onSave({ destination, targetField })
        break
      case 'option':
        onSave({ destination, config: { optionName: optionName.trim() } })
        break
      default:
        onSave({ destination, ownerType, namespace: namespace.trim(), key: key.trim(), name: name.trim(), description: description.trim() || null, type })
    }
  }

  return (
    <Modal
      title={`Where does "${d.source.label}" go?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" form="definition-form" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save and approve'}</button>
        </>
      }
    >
      <form id="definition-form" onSubmit={submit} className="form">
        {error && <div className="banner banner-error">{error}</div>}
        <label>
          Destination in Shopify
          <select value={destination} onChange={(e) => setDestination(e.target.value as Destination)}>
            <option value="tag">Product tag</option>
            <option value="field">Standard Shopify field</option>
            <option value="option">Variant option</option>
            <option value="metafield">Metafield</option>
          </select>
        </label>
        <div className="hint">{DESTINATION_HELP[destination]}</div>

        {destination === 'tag' && (
          <>
            <label>
              How to build the tag
              <select value={tagMode} onChange={(e) => setTagMode(e.target.value as 'flag' | 'value')}>
                <option value="flag">Add one fixed tag when the value is Yes</option>
                <option value="value">Add each value as a tag</option>
              </select>
            </label>
            {tagMode === 'flag' ? (
              <>
                <label>
                  Tag
                  <input value={tag} maxLength={255} onChange={(e) => setTag(e.target.value)} aria-invalid={!tagOk} />
                </label>
                <div className="hint">Products where “{d.source.label}” is Yes get the tag <code>{tag.trim() || '…'}</code>. Others get nothing.</div>
              </>
            ) : (
              <>
                <label>
                  Prefix (optional)
                  <input value={prefix} maxLength={100} onChange={(e) => setPrefix(e.target.value)} placeholder="e.g. Gender" aria-invalid={!tagOk} />
                </label>
                <div className="hint">Example tag: <code>{prefix.trim() ? `${prefix.trim()}: ` : ''}{example.slice(0, 40)}</code></div>
              </>
            )}
            {!tagOk && <div className="hint error-text">A tag cannot be empty or contain a comma.</div>}
          </>
        )}

        {destination === 'field' && (
          <>
            <label>
              Shopify field
              <select value={targetField} onChange={(e) => setTargetField(e.target.value)}>
                <option value="">— Choose a field —</option>
                {catalog.levels.map((lvl) => {
                  const fields = catalog.fields.filter((f) => f.level === lvl.id)
                  return fields.length === 0 ? null : (
                    <optgroup key={lvl.id} label={lvl.label}>
                      {fields.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                    </optgroup>
                  )
                })}
              </select>
            </label>
            {chosenField && <div className="hint">{chosenField.description}</div>}
          </>
        )}

        {destination === 'option' && (
          <>
            <label>
              Option name
              <input value={optionName} maxLength={255} onChange={(e) => setOptionName(e.target.value)} />
            </label>
            <div className="hint">Each variant gets this option with its own value, e.g. <code>{optionName.trim() || 'Option'}: {example.slice(0, 30)}</code>.</div>
          </>
        )}

        {destination === 'metafield' && (
          <>
            <label>
              Belongs to
              <select value={ownerType} onChange={(e) => setOwnerType(e.target.value as OwnerType)}>
                <option value="PRODUCT">Product</option>
                <option value="VARIANT">Variant</option>
              </select>
            </label>
            <div className="form-row">
              <label>
                Namespace
                <input value={namespace} maxLength={255} onChange={(e) => setNamespace(e.target.value)} aria-invalid={!nsOk} />
              </label>
              <label>
                Key
                <input value={key} maxLength={64} onChange={(e) => setKey(e.target.value)} aria-invalid={!keyOk} />
              </label>
            </div>
            <div className={`hint ${nsOk && keyOk ? '' : 'error-text'}`}>
              {nsOk && keyOk
                ? <>Shopify identifier: <code>{namespace.trim()}.{key.trim()}</code></>
                : 'Namespace: 3–255 characters. Key: 2–64 characters. Letters, digits, underscore and hyphen only.'}
            </div>
            <label>
              Name shown in Shopify admin
              <input value={name} maxLength={255} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Type
              <select value={type} onChange={(e) => setType(e.target.value)}>
                {categories.map((c) => (
                  <optgroup key={c} label={CATEGORY_LABELS[c] ?? c}>
                    {catalog.types.filter((t) => t.category === c).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            {chosenType && <div className="hint"><code>{chosenType.id}</code> · {chosenType.description}</div>}
            <label>
              Description (optional)
              <textarea rows={2} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </>
        )}
      </form>
    </Modal>
  )
}
