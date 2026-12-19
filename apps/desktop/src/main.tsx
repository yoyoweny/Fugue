import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import '@xterm/xterm/css/xterm.css';
import { App } from './App';
import { initDesktopDiagnostics } from './services/desktop-diagnostics';
import './styles/workbench.css';

initDesktopDiagnostics();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Fugue Workbench root container (#root) not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
