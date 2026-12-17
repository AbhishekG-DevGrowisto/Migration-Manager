import { Link } from 'react-router-dom'

export default function NotFound() {
  return (
    <div className="card empty">
      <p>Page not found.</p>
      <Link to="/">Back to dashboard</Link>
    </div>
  )
}
