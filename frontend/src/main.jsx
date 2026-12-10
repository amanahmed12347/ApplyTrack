import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, Link, RouterProvider } from 'react-router'
import { AuthPage, Landing } from './AuthPages.jsx'
import { Security, Workspace } from './Workspace.jsx'
import { Dashboard } from './dashboard/Dashboard.jsx'
import { Board } from './applications/Board.jsx'
import { Calendar } from './scheduling/Calendar.jsx'
import { Applications } from './applications/Applications.jsx'
import { ApplicationForm, EditApplication } from './applications/ApplicationForm.jsx'
import { ApplicationDetails } from './applications/ApplicationDetails.jsx'
import { EventDetails } from './scheduling/Events.jsx'
import { Upcoming } from './scheduling/Upcoming.jsx'
import { NotificationPreferences, Notifications } from './scheduling/Notifications.jsx'
import { Resumes } from './records/Resumes.jsx'
import { FollowUpDetails } from './records/Notes.jsx'
import './styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const router = createBrowserRouter([
  { path: '/', element: <Landing /> },
  { path: '/register', element: <AuthPage key="register" register /> },
  { path: '/login', element: <AuthPage key="login" /> },
  { path: '/workspace', element: <Workspace />, children: [
    { index: true, element: <Dashboard /> },
    { path: 'security', element: <Security /> },
    { path: 'applications', element: <Applications /> },
    { path: 'applications/board', element: <Board /> },
    { path: 'applications/new', element: <ApplicationForm /> },
    { path: 'applications/:id', element: <ApplicationDetails /> },
    { path: 'applications/:id/edit', element: <EditApplication /> },
    { path: 'interviews/:id', element: <EventDetails /> },
    { path: 'upcoming', element: <Upcoming /> },
    { path: 'calendar', element: <Calendar /> },
    { path: 'notifications', element: <Notifications /> },
    { path: 'notifications/preferences', element: <NotificationPreferences /> },
    { path: 'resumes', element: <Resumes /> },
    { path: 'follow-ups/:id', element: <FollowUpDetails /> },
  ] },
  { path: '*', element: <main className="center-state"><h1>Page not found</h1><Link className="button primary" to="/">Go home</Link></main> },
])

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
