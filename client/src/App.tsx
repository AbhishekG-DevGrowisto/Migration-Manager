import { Route, Routes } from 'react-router-dom'
import AppLayout from './layouts/AppLayout'
import Dashboard from './pages/Dashboard'
import MappingPage from './pages/MappingPage'
import MetafieldsPage from './pages/MetafieldsPage'
import MetaobjectsPage from './pages/MetaobjectsPage'
import NotFound from './pages/NotFound'
import PackagePage from './pages/PackagePage'
import ValidationPage from './pages/ValidationPage'
import ProjectDetail from './pages/ProjectDetail'
import Projects from './pages/Projects'

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:id" element={<ProjectDetail />} />
        <Route path="projects/:id/files/:fileId/mapping" element={<MappingPage />} />
        <Route path="projects/:id/files/:fileId/metafields" element={<MetafieldsPage />} />
        <Route path="projects/:id/files/:fileId/metaobjects" element={<MetaobjectsPage />} />
        <Route path="projects/:id/files/:fileId/validation" element={<ValidationPage />} />
        <Route path="projects/:id/files/:fileId/package" element={<PackagePage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
