import 'loopzero-ui/components.css'
import 'loopzero-ui/fonts.css'
import './webchat.css'

import { createRoot } from 'react-dom/client'

import { ChatApp } from './chat-app.js'
import { startTheme } from './theme.js'

startTheme()

const root = document.getElementById('root')
if (root === null) throw new Error('the WebChat page has no #root element to mount on')
createRoot(root).render(<ChatApp />)
