import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/workbench.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('ConsumAgent Workbench root container (#root) not found.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
