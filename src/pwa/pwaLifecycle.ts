import {registerSW} from 'virtual:pwa-register';
import {showIosInstallGuideModal} from './modals';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let updateServiceWorkerFn: ((reloadPage?: boolean) => Promise<void>) | null = null;

function isIosDevice(): boolean {
  const ua = window.navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandaloneMode(): boolean {
  const nav = window.navigator as Navigator & {standalone?: boolean};
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true
  );
}

function updateInstallButtonVisibility(): void {
  const btn = document.getElementById('pwa-install-btn');
  const label = document.getElementById('pwa-install-label');
  if (!btn) return;

  if (isStandaloneMode()) {
    btn.classList.add('hidden');
    return;
  }

  if (deferredPrompt || isIosDevice()) {
    btn.classList.remove('hidden');
    if (label) {
      label.textContent = isIosDevice() && !deferredPrompt ? 'Cài iPhone' : 'Cài App';
    }
  } else {
    // Still show subtle install helper on desktop browsers so macOS Safari / desktop users can install easily
    btn.classList.remove('hidden');
    if (label) label.textContent = 'Cài App';
  }
}

function showUpdateBanner(): void {
  const banner = document.getElementById('pwa-update-banner');
  if (!banner) return;
  banner.classList.remove('hidden');
}

export function initPwaLifecycle(onToast?: (msg: string, type?: 'success' | 'error' | 'info') => void): void {
  updateInstallButtonVisibility();

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    updateInstallButtonVisibility();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    updateInstallButtonVisibility();
    onToast?.('Đã cài đặt DEVIC Wealth thành ứng dụng độc lập!', 'success');
  });

  const installBtn = document.getElementById('pwa-install-btn');
  installBtn?.addEventListener('click', async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      updateInstallButtonVisibility();
      if (choice.outcome === 'accepted') {
        onToast?.('Đang cài đặt ứng dụng vào máy...', 'info');
      }
      return;
    }
    showIosInstallGuideModal();
  });

  const applyUpdateBtn = document.getElementById('pwa-apply-update-btn');
  applyUpdateBtn?.addEventListener('click', async () => {
    if (updateServiceWorkerFn) {
      await updateServiceWorkerFn(true);
    } else {
      window.location.reload();
    }
  });

  const dismissUpdateBtn = document.getElementById('pwa-dismiss-update-btn');
  dismissUpdateBtn?.addEventListener('click', () => {
    document.getElementById('pwa-update-banner')?.classList.add('hidden');
  });

  if ('serviceWorker' in navigator) {
    try {
      updateServiceWorkerFn = registerSW({
        immediate: true,
        onNeedRefresh() {
          showUpdateBanner();
        },
        onOfflineReady() {
          const badge = document.getElementById('pwa-offline-ready-pill');
          if (badge) {
            badge.classList.remove('hidden');
            badge.classList.add('inline-flex');
          }
        },
        onRegisterError(err) {
          console.info('SW registration skipped/error:', err);
        },
      });
    } catch (err) {
      console.info('SW init fallback:', err);
    }
  }
}
