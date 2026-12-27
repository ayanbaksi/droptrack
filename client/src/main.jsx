import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import './features.css';
import { ThemeProvider } from './lib/theme.jsx';
import { ToastProvider } from './lib/toasts.jsx';
import { ConfigProvider } from './lib/hooks.jsx';
import { registerSW } from './lib/push.js';
import Landing from './pages/Landing.jsx';
import StartShop from './pages/StartShop.jsx';
import NotFound from './pages/NotFound.jsx';
import BoardApp from './board/BoardApp.jsx';
import RiderApp from './rider/RiderApp.jsx';
import Guide from './components/Guide.jsx';
import Track from './track/Track.jsx';

registerSW();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider>
      <ConfigProvider>
        <ToastProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/start" element={<StartShop />} />
              <Route path="/board/*" element={<BoardApp />} />
              <Route path="/rider/*" element={<RiderApp />} />
              <Route path="/t/:token" element={<Track />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
            <Guide />
          </BrowserRouter>
        </ToastProvider>
      </ConfigProvider>
    </ThemeProvider>
  </StrictMode>,
);
