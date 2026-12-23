// Google Analytics Integration (disabled by default without valid config and explicit user consent)

declare global {
  interface Window {
    dataLayer: unknown[];
    gtag: (...args: unknown[]) => void;
  }
}

const CONSENT_STORAGE_KEY = 'gb-coder-analytics-consent-v1';
export const ANALYTICS_CONSENT_EVENT = 'gb-coder-analytics-consent-changed';
const GA_MEASUREMENT_ID_RE = /^G-[A-Z0-9]{6,12}$/;

function readConfiguredGaId(): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  const raw = (metaEnv?.VITE_GA_MEASUREMENT_ID ?? '').trim();
  return isValidGaMeasurementId(raw) ? raw : '';
}

export function isValidGaMeasurementId(id?: string | null): boolean {
  if (!id || typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed || /^G-X+$/i.test(trimmed)) return false;
  return GA_MEASUREMENT_ID_RE.test(trimmed);
}

export const GA_MEASUREMENT_ID: string = readConfiguredGaId();

export function isDoNotTrackEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const dnt =
    navigator.doNotTrack ??
    (typeof window !== 'undefined' ? (window as unknown as { doNotTrack?: string }).doNotTrack : undefined);
  return dnt === '1' || dnt === 'yes';
}

export function hasAnalyticsConsent(): boolean {
  if (typeof window === 'undefined') return false;
  if (isDoNotTrackEnabled()) return false;
  try {
    return window.localStorage.getItem(CONSENT_STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function setAnalyticsConsent(granted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (granted) {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
    } else {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, 'denied');
    }
    window.dispatchEvent(new CustomEvent(ANALYTICS_CONSENT_EVENT, { detail: { granted } }));
  } catch {
    // Storage unavailable; analytics stays disabled.
  }
}

export function isAnalyticsEnabled(explicitId?: string): boolean {
  const id = explicitId !== undefined ? explicitId.trim() : GA_MEASUREMENT_ID;
  if (!isValidGaMeasurementId(id)) return false;
  if (isDoNotTrackEnabled()) return false;
  return hasAnalyticsConsent();
}

export const initGA = (measurementId?: string): boolean => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const targetId = (measurementId ?? GA_MEASUREMENT_ID).trim();
  if (!isAnalyticsEnabled(targetId)) return false;

  if (document.getElementById('ga-script')) return true;

  const script = document.createElement('script');
  script.id = 'ga-script';
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(targetId)}`;
  document.head.appendChild(script);

  window.dataLayer = window.dataLayer || [];
  function gtag(...args: unknown[]) {
    window.dataLayer.push(args);
  }
  window.gtag = gtag;

  gtag('js', new Date());
  gtag('config', targetId, { anonymize_ip: true });
  return true;
};

export const logPageView = (path: string, measurementId?: string): void => {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') return;
  const targetId = (measurementId ?? GA_MEASUREMENT_ID).trim();
  if (!isAnalyticsEnabled(targetId)) return;
  window.gtag('config', targetId, {
    page_path: path,
    anonymize_ip: true,
  });
};

export const logEvent = (category: string, action: string, label?: string): void => {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') return;
  if (!isAnalyticsEnabled()) return;
  window.gtag('event', action, {
    event_category: category,
    event_label: label,
  });
};
