import Modal from './Modal'

interface Props {
  title: string
  message: string
  confirmLabel: string
  busy?: boolean
  error?: string
  onConfirm: () => void
  onClose: () => void
}

export default function ConfirmDialog({ title, message, confirmLabel, busy, error, onConfirm, onClose }: Props) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    >
      {error && <div className="banner banner-error">{error}</div>}
      <p>{message}</p>
    </Modal>
  )
}
