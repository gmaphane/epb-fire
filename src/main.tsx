import './core/install'; // capture the install prompt as early as possible
import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import './styles.css';
import { App } from './ui/App';
import { startApp } from './boot';
import { setState } from './core/store';

const updateSW = registerSW({
  onNeedRefresh() {
    setState({ updateReady: () => void updateSW(true) });
  },
  // a tab left open for days (the control room) would never hear of a new version: look every 30 min and whenever
  // the app comes back to the front; the "Update ready" button then appears (the page is never reloaded by itself)
  onRegisteredSW(_url, r) {
    if (!r) return;
    const check = () => { if (navigator.onLine) void r.update().catch(() => {}); };
    setInterval(check, 30 * 60_000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  },
});

render(<App />, document.getElementById('app')!);
void startApp();
