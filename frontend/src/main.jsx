import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Link, Route, Routes } from 'react-router'
import { AuthPage, Landing } from './AuthPages.jsx'
import { Overview, Security, Workspace } from './Workspace.jsx'
import './styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route index element={<Landing />} />
          <Route path="register" element={<AuthPage key="register" register />} />
          <Route path="login" element={<AuthPage key="login" />} />
          <Route path="workspace" element={<Workspace />}>
            <Route index element={<Overview />} />
            <Route path="security" element={<Security />} />
          </Route>
          <Route path="*" element={<main className="center-state"><h1>Page not found</h1><Link className="button primary" to="/">Go home</Link></main>} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
