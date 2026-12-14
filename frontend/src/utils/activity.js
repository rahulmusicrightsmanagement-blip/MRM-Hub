import { withApiBase } from './api';

/**
 * Report a page view, a record being opened, or an export to the activity log.
 *
 * Deliberately NOT authFetch: authFetch treats every POST as a data change
 * (it fires `mrm:data-mutated`, which refetches the page) and blocks guests
 * from POSTing at all, which would also show them an error toast. A view is
 * neither, so this goes straight to fetch. Failures are ignored, because the
 * log must never get in anyone's way.
 */
const recent = new Map();
const DEDUPE_MS = 5000;

export const trackActivity = (payload = {}) => {
  try {
    const token = globalThis.localStorage?.getItem('token');
    if (!token) return;
    const path = payload.path || `${window.location.pathname}${window.location.search}`;
    const body = { ...payload, path };

    // React StrictMode and quick re-renders fire effects twice; one is enough.
    const key = JSON.stringify(body);
    const now = Date.now();
    if (recent.has(key) && now - recent.get(key) < DEDUPE_MS) return;
    recent.set(key, now);
    if (recent.size > 50) recent.delete(recent.keys().next().value);

    fetch(withApiBase('/api/activity/view'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* never let logging break the page */
  }
};

export const trackExport = (fileName) => trackActivity({ kind: 'export', detail: fileName });
