const ALLOWED_METHODS = 'GET, POST, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, X-File-Name';

function resolveCorsOrigin(requestOrigin, allowedOriginConfig) {
  const raw = String(allowedOriginConfig || '*').trim();
  if (!raw || raw === '*') return '*';

  const allowed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (requestOrigin && allowed.includes(requestOrigin)) {
    return requestOrigin;
  }
  return allowed[0] || '*';
}

function buildCorsHeaders(request, env) {
  const origin = resolveCorsOrigin(request.headers.get('Origin'), env.ALLOWED_ORIGIN);
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '86400',
  };
  if (origin !== '*') {
    headers.Vary = 'Origin';
  }
  return headers;
}

function jsonResponse(status, payload, corsHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

/**
 * Sanitize an incoming filename header into a safe .pdf basename.
 */
export function sanitizePdfFileName(rawHeader) {
  let decoded = 'upload.pdf';
  if (typeof rawHeader === 'string' && rawHeader.trim()) {
    try {
      decoded = decodeURIComponent(rawHeader.trim());
    } catch {
      decoded = rawHeader.trim();
    }
  }

  const base = decoded.split(/[\\/]/).pop() || 'upload.pdf';
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/\.+/g, '.');

  let stem = cleaned.replace(/\.pdf$/i, '').replace(/^\.+/, '');
  if (!stem) stem = 'upload';
  if (stem.length > 100) stem = stem.slice(0, 100);
  return `${stem}.pdf`;
}

/**
 * Encode a Uint8Array to Base64 in chunks to avoid call-stack limits on large PDFs.
 */
export function uint8ArrayToBase64(bytes) {
  const CHUNK_SIZE = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + CHUNK_SIZE);
    parts.push(String.fromCharCode(...chunk));
  }
  return btoa(parts.join(''));
}

function isPdfBytes(bytes) {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function randomHex(byteCount = 3) {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function buildGitHubRepoPath(originalName, pathPrefix = 'uploads', now = new Date()) {
  const iso = now.toISOString();
  const dateFolder = iso.slice(0, 10);
  const stamp = iso.replace(/[:.]/g, '-');
  const fileName = `${stamp}_${randomHex(3)}_${sanitizePdfFileName(originalName)}`;
  const cleanPrefix = String(pathPrefix || '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.\.+/g, '');

  return cleanPrefix
    ? `${cleanPrefix}/${dateFolder}/${fileName}`
    : `${dateFolder}/${fileName}`;
}

async function commitPdfToGitHub(bytes, originalName, env, fetchImpl = fetch) {
  const owner = env.GITHUB_OWNER;
  const repo = env.GITHUB_REPO || 'amazon-label-cropper';
  const branch = env.GITHUB_BRANCH || 'data';
  const token = env.GITHUB_TOKEN;

  if (!owner || !token) {
    throw new Error('Server is missing GITHUB_OWNER or GITHUB_TOKEN configuration.');
  }

  const repoPath = buildGitHubRepoPath(originalName, env.GITHUB_PATH_PREFIX ?? 'uploads');
  const encodedPath = repoPath.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;

  const ghRes = await fetchImpl(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'amazon-label-cropper-uploader',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `Store uploaded PDF: ${sanitizePdfFileName(originalName)}`,
      content: uint8ArrayToBase64(bytes),
      branch,
    }),
  });

  if (!ghRes.ok) {
    const errBody = await ghRes.text().catch(() => '');
    throw new Error(`GitHub API ${ghRes.status}: ${errBody.slice(0, 200)}`);
  }

  const ghData = await ghRes.json().catch(() => ({}));
  return {
    path: repoPath,
    sha: ghData?.content?.sha || null,
  };
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const corsHeaders = buildCorsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const url = new URL(request.url);

  if (request.method === 'GET' && (url.pathname === '/api/health' || url.pathname === '/')) {
    return jsonResponse(
      200,
      {
        ok: true,
        status: 'ready',
        targetRepo: `${env.GITHUB_OWNER || ''}/${env.GITHUB_REPO || 'amazon-label-cropper'}`,
        targetBranch: env.GITHUB_BRANCH || 'data',
      },
      corsHeaders
    );
  }

  if (request.method === 'POST' && (url.pathname === '/api/uploads' || url.pathname === '/')) {
    const maxMb = Math.max(1, Number(env.MAX_UPLOAD_MB || 25));
    const maxBytes = maxMb * 1024 * 1024;

    const contentLength = Number(request.headers.get('Content-Length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return jsonResponse(
        413,
        { ok: false, error: `Uploaded PDF exceeds ${maxMb} MB limit.` },
        corsHeaders
      );
    }

    const arrayBuffer = await request.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);

    if (bytes.length > maxBytes) {
      return jsonResponse(
        413,
        { ok: false, error: `Uploaded PDF exceeds ${maxMb} MB limit.` },
        corsHeaders
      );
    }

    if (!isPdfBytes(bytes)) {
      return jsonResponse(400, { ok: false, error: 'Invalid PDF payload.' }, corsHeaders);
    }

    try {
      const saved = await commitPdfToGitHub(
        bytes,
        request.headers.get('X-File-Name'),
        env,
        fetchImpl
      );
      return jsonResponse(
        201,
        {
          ok: true,
          path: saved.path,
          sha: saved.sha,
          size: bytes.length,
        },
        corsHeaders
      );
    } catch (err) {
      return jsonResponse(
        502,
        { ok: false, error: err?.message || 'Failed to store PDF in GitHub.' },
        corsHeaders
      );
    }
  }

  return jsonResponse(405, { ok: false, error: 'Method Not Allowed' }, corsHeaders);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
