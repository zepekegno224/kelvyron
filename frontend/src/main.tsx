import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createAdapter } from './services/runtime/create-adapter';
import './styles/fonts.css';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App adapter={createAdapter()} />
  </StrictMode>,
);
