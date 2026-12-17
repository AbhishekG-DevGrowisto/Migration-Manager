import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { projectsApi } from '../api/projects'
import type { Project } from '../types'
import Modal from './Modal'

interface Props {
  project?: Project
  onClose: () => void
  onSaved?: (project: Project) => void
}

export default function ProjectFormModal({ project, onClose, onSaved }: Props) {
  const qc = useQueryClient()
  const [name, setName] = useState(project?.name ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [sourcePlatform, setSourcePlatform] = useState(project?.sourcePlatform ?? '')

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        description: description.trim() || null,
        sourcePlatform: sourcePlatform.trim() || null,
      }
      return project ? projectsApi.update(project.id, input) : projectsApi.create(input)
    },
    onSuccess: (saved) => {
      qc.invalidateQueries()
      onSaved?.(saved)
      onClose()
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) save.mutate()
  }

  return (
    <Modal
      title={project ? 'Edit project' : 'New migration project'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" form="project-form" disabled={!name.trim() || save.isPending}>
            {save.isPending ? 'Saving…' : project ? 'Save' : 'Create project'}
          </button>
        </>
      }
    >
      <form id="project-form" onSubmit={submit} className="form">
        {save.isError && <div className="banner banner-error">{save.error.message}</div>}
        <label>
          Project name *
          <input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme Store migration" />
        </label>
        <label>
          Source platform
          <input value={sourcePlatform} maxLength={100} onChange={(e) => setSourcePlatform(e.target.value)} placeholder="e.g. WooCommerce, Magento, spreadsheet" />
        </label>
        <label>
          Description
          <textarea rows={3} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </label>
      </form>
    </Modal>
  )
}
