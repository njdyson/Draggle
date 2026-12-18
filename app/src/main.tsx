import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './pwa.css';
import './mobile.css';

createRoot(document.getElementById('root')!).render(<App />);
