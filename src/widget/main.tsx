import { createRoot } from 'react-dom/client'
import '../ui/ui.css'
import { Widget } from './Widget.tsx'

createRoot(document.getElementById('root')!).render(<Widget />)
