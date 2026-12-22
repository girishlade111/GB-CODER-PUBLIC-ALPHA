// Privacy-gated Analytics Service
// Disabled by default without valid GA4 configuration, DNT=off, and explicit user consent.

import {
  GA_MEASUREMENT_ID,
  hasAnalyticsConsent,
  isAnalyticsEnabled,
  isDoNotTrackEnabled,
  isValidGaMeasurementId,
} from '../utils/analytics';

type AnalyticsEvent = {
  category: string;
  action: string;
  label?: string;
  value?: number;
};

class AnalyticsService {
  private isInitialized = false;
  private activeTrackingId = '';

  initialize(trackingId?: string): boolean {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    const candidate = (trackingId ?? GA_MEASUREMENT_ID).trim();
    if (!isValidGaMeasurementId(candidate)) return false;
    if (isDoNotTrackEnabled() || !hasAnalyticsConsent()) return false;
    if (this.isInitialized && this.activeTrackingId === candidate) return true;

    const scriptId = 'ga-script';
    if (!document.getElementById(scriptId)) {
      const script = document.createElement('script');
      script.id = scriptId;
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(candidate)}`;
      document.head.appendChild(script);
    }

    const w = window as unknown as { dataLayer: unknown[]; gtag: (...args: unknown[]) => void };
    w.dataLayer = w.dataLayer || [];
    function gtag(...args: unknown[]) {
      w.dataLayer.push(args);
    }
    w.gtag = gtag;
    gtag('js', new Date());
    gtag('config', candidate, { anonymize_ip: true });

    this.activeTrackingId = candidate;
    this.isInitialized = true;
    return true;
  }

  private canTrack(): boolean {
    if (typeof window === 'undefined') return false;
    if (!this.isInitialized || !this.activeTrackingId) return false;
    return isAnalyticsEnabled(this.activeTrackingId);
  }

  trackPageView(path: string, title?: string): void {
    if (!this.canTrack()) return;
    const w = window as unknown as { gtag?: (...args: unknown[]) => void };
    w.gtag?.('event', 'page_view', {
      page_path: path,
      page_title: title,
    });
  }

  trackEvent({ category, action, label, value }: AnalyticsEvent): void {
    if (!this.canTrack()) return;
    const w = window as unknown as { gtag?: (...args: unknown[]) => void };
    w.gtag?.('event', action, {
      event_category: category,
      event_label: label,
      value,
    });
  }

  trackCodeExecution(language: string): void {
    this.trackEvent({
      category: 'Code',
      action: 'execute',
      label: language,
    });
  }

  trackCodeSave(method: 'auto' | 'manual'): void {
    this.trackEvent({
      category: 'Code',
      action: 'save',
      label: method,
    });
  }

  trackFeatureUsage(feature: string): void {
    this.trackEvent({
      category: 'Feature',
      action: 'use',
      label: feature,
    });
  }

  trackError(error: Error, context?: string): void {
    this.trackEvent({
      category: 'Error',
      action: 'exception',
      label: context || error.message,
    });
  }
}

export const analyticsService = new AnalyticsService();
