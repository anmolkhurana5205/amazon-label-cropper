import { BACKEND_CONFIG } from './config.js';

/**
 * Resolve the configured Worker `/api/uploads` URL, or null when unconfigured.
 */
export function resolveUploadEndpoint(config = BACKEND_CONFIG) {
  const configured = typeof config?.uploadEndpointUrl === 'string'
    ? config.uploadEndpointUrl.trim().replace(/\/+$/, '')
    : '';

  return configured ? `${configured}/api/uploads` : null;
}

/**
 * Send uploaded original PDF files to the configured Worker endpoint without
 * interrupting the user's label cropping flow if the endpoint is unreachable.
 */
export async function saveUploadedPdfsToBackend(entries, options = {}) {
  const endpointUrl =
    options.endpointUrl !== undefined
      ? options.endpointUrl
      : resolveUploadEndpoint(options.config);

  if (!endpointUrl || !Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return [];
  }

  const results = [];
  for (const entry of entries) {
    try {
      const response = await fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          'X-File-Name': encodeURIComponent(entry.name || 'upload.pdf'),
        },
        body: entry.bytes,
      });

      if (!response.ok) {
        console.warn(`PDF backup failed for ${entry.name}: HTTP ${response.status}`);
        results.push({ name: entry.name, ok: false, status: response.status });
      } else {
        const data = await response.json().catch(() => ({ ok: true }));
        results.push({ name: entry.name, ok: true, ...data });
      }
    } catch (err) {
      console.warn(`PDF backup skipped for ${entry.name}:`, err?.message || err);
      results.push({ name: entry.name, ok: false, error: err?.message || String(err) });
    }
  }

  return results;
}
