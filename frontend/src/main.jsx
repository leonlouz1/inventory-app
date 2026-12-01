import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ClerkProvider } from '@clerk/clerk-react'
import './index.css'
import App from './App.jsx'

// After a new version is deployed, a page that was already open asks for old
// code files that no longer exist (e.g. the Excel export). Reload once to get
// the new version instead of showing "Failed to fetch dynamically imported module".
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('reloadedForNewVersion') || 0)
  if (Date.now() - last < 60000) return // already reloaded just now; let the error show
  event.preventDefault()
  sessionStorage.setItem('reloadedForNewVersion', String(Date.now()))
  window.location.reload()
})

const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
if (!PUBLISHABLE_KEY) throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY")

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ClerkProvider publishableKey={PUBLISHABLE_KEY}>
      <App />
    </ClerkProvider>
  </StrictMode>,
)
