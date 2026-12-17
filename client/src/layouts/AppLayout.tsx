import { NavLink, Outlet } from 'react-router-dom'

const upcoming = ['File Upload', 'Data Analysis', 'Field Mapping', 'Metafields', 'Metaobjects', 'Validation', 'Import Package']

export default function AppLayout() {
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span>Migration Manager</span>
        </div>
        <nav>
          <NavLink to="/" end className="nav-item">Dashboard</NavLink>
          <NavLink to="/projects" className="nav-item">Projects</NavLink>
        </nav>
        <div className="nav-section">Coming in later phases</div>
        {upcoming.map((label) => (
          <div key={label} className="nav-item disabled">{label}</div>
        ))}
        <div className="sidebar-foot">Local-only · no Shopify connection</div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  )
}
