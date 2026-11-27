import 'loopzero-ui/components.css'
import 'loopzero-ui/fonts.css'
import './webchat.css'

import { createRoot } from 'react-dom/client'

import { ChatApp } from './chat-app.js'

// The kit's dark palette is the class `dark`; the page follows the system setting.
const dark = window.matchMedia('(prefers-color-scheme: dark)')
const followSystem = (): void =>
  void document.documentElement.classList.toggle('dark', dark.matches)
followSystem()
dark.addEventListener('change', followSystem)

const root = document.getElementById('root')
if (root === null) throw new Error('the WebChat page has no #root element to mount on')
createRoot(root).render(<ChatApp />)
