import { registerSW } from 'virtual:pwa-register';

type UpdateListener = (needRefresh: boolean) => void;

let needRefreshState = false;
let updateSWFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let initialized = false;
const listeners = new Set<UpdateListener>();

function notifyListeners() {
  listeners.forEach((cb) => {
    try {
      cb(needRefreshState);
    } catch {
      // ignore listener errors
    }
  });
}

export function initControlledPwaUpdater(): void {
  if (initialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  initialized = true;

  try {
    updateSWFn = registerSW({
      immediate: true,
      onNeedRefresh() {
        needRefreshState = true;
        notifyListeners();
      },
      onOfflineReady() {
        // Offline precache prêt — ne perturbe pas les données locales
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;

        const checkUpdate = () => {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          void registration.update().catch(() => {});
        };

        // Vérification périodique douce (10 min) + reprise au premier plan
        window.setInterval(checkUpdate, 10 * 60 * 1000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkUpdate();
          }
        });
      },
    });
  } catch (err) {
    console.warn('[PWA] Enregistrement Service Worker ignoré:', err);
  }
}

export function subscribeToPwaUpdate(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(needRefreshState);
  return () => {
    listeners.delete(listener);
  };
}

export async function activatePwaUpdateNow(): Promise<void> {
  // Active la nouvelle version du Service Worker sans jamais effacer localStorage ni IndexedDB
  if (updateSWFn) {
    needRefreshState = false;
    notifyListeners();
    await updateSWFn(true);
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

export function dismissPwaUpdateBanner(): void {
  needRefreshState = false;
  notifyListeners();
}
