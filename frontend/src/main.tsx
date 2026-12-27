import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { useAppStore } from './store/useAppStore'

window.electron?.onLoss(() => {
  const state = useAppStore.getState()
  if (state.currentDocument && (state.tokenMapId || state.isLoading)) {
    state.failReview('Local processing stopped. Scan again and review all redactions. A new session cannot restore earlier replies.')
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
