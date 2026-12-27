import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import PlatformPage from './platform/PlatformPage.jsx'
import { IS_PLATFORM } from './school.js'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {IS_PLATFORM ? <PlatformPage /> : <App />}
  </StrictMode>,
)
