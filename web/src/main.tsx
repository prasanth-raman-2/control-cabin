import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installExternalLinkGuard } from './lib/externalLinks';
import './index.css';
import '@xterm/xterm/css/xterm.css';

installExternalLinkGuard();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
