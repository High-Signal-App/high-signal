import { classifyUserAgent } from '@high-signal/shared';
import { APP_HEALTH_PUBLIC_KEY } from '../../../lib/app-health-public';

const suppressed = new WeakSet<Document>();

function marked(url: string) {
  const params = new URL(url).searchParams;
  return ['fleet_qa', 'fleet_internal', 'probe'].some((name) => params.has(name));
}

function optedOut() {
  return (
    navigator.doNotTrack === '1' ||
    navigator.doNotTrack === 'yes' ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl ||
    localStorage.getItem(`h:${APP_HEALTH_PUBLIC_KEY}:ignore`) === '1'
  );
}

export function canReportProof() {
  if (suppressed.has(document)) return false;
  try {
    const initial = performance.getEntriesByType('navigation')[0]?.name;
    if (
      navigator.webdriver ||
      !navigator.userAgent ||
      classifyUserAgent(navigator.userAgent) !== 'unknown' ||
      /headless|bot|crawl|spider|lighthouse|phantom|webpagetest|playwright|puppeteer/i.test(
        navigator.userAgent
      ) ||
      (initial && marked(initial)) ||
      marked(location.href) ||
      optedOut()
    ) {
      suppressed.add(document);
      return false;
    }
    return (
      location.origin === 'https://highsignal.app' &&
      /^\/signals\/[^/]+\/?$/.test(location.pathname) &&
      window.self === window.top
    );
  } catch {
    return false;
  }
}

// Identifiers live only in this single envelope. Never transmit a slug or join
// a reader to another event. Failure spends the document's one attempt too.
export function reportProof() {
  if (document.hidden || !canReportProof()) return;
  suppressed.add(document);
  try {
    void fetch('https://ingest.sassmaker.com/v1/browser', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        schema_version: 1,
        public_key: APP_HEALTH_PUBLIC_KEY,
        batch_id: crypto.randomUUID(),
        session_id: crypto.randomUUID(),
        events: [
          {
            event_id: crypto.randomUUID(),
            timestamp: Date.now(),
            type: 'event',
            path: '/signals/:slug',
            name: 'signal.proof_exposed',
            referrer: '',
          },
        ],
      }),
    }).catch(() => {});
  } catch {
    // Measurement cannot interrupt reading.
  }
}
