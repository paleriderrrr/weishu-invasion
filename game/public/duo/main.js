import '../js/ui/compat.js';
import { render } from '../vendor/preact.module.js';
import { useEffect } from '../vendor/hooks.module.js';
import { registerImportedAssetWorker } from '../js/assetCache.js';
import { html, Icon } from '../js/ui/components.js';
import { installDeviceSupport } from '../js/ui/device.js';
import { startBuildGuard } from '../js/ui/buildGuard.js';
import { initLang, useLang } from '../js/ui/lang.js';
import { t } from '../../shared/i18n.js';
import { DuoScreen, hasDuoRoom } from './play.js';

const Screen = location.pathname.startsWith('/duo') ? DuoScreen : Home;
const roomLink = new URL('/duo/', location.href);
const invitedRoom = new URLSearchParams(location.search).get('room');
if (invitedRoom) roomLink.searchParams.set('room', invitedRoom);

function Home() {
  return html`<main class="duo-home">
    <div class="duo-home__grid" aria-hidden="true"></div>
    <div class="duo-home__body">
      <h1>${t('对抗模式')}</h1>
      <a class="btn btn--primary duo-home__enter" href=${roomLink.pathname + roomLink.search}>
        <${Icon} name="play" class="btn__icon" />
        <span class="btn__label">${t('进入对抗')}</span>
      </a>
    </div>
  </main>`;
}

function App() {
  useLang();
  const title = t('对抗模式');
  useEffect(() => { document.title = title; }, [title]);
  return html`<div class="app-root">
    <div class="app-bg" aria-hidden="true"></div>
    <${Screen} />
  </div>`;
}

installDeviceSupport();
void registerImportedAssetWorker();
await initLang();
render(html`<${App} />`, document.getElementById('app'));
document.getElementById('boot').remove();
startBuildGuard({ inMatch: hasDuoRoom });
