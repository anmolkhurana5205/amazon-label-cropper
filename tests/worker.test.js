import test from 'node:test';
import assert from 'node:assert/strict';

import {
  handleRequest,
  sanitizePdfFileName,
  uint8ArrayToBase64,
} from '../worker/index.js';
import {
  resolveUploadEndpoint,
  saveUploadedPdfsToBackend,
} from '../src/uploader.js';

test('worker sanitizePdfFileName cleans traversal and special characters', () => {
  assert.equal(sanitizePdfFileName('../../order (1).pdf'), 'order_1_.pdf');
  assert.equal(sanitizePdfFileName('C:\\labels\\batch%202.PDF'), 'batch_2.pdf');
  assert.equal(sanitizePdfFileName(''), 'upload.pdf');
});

test('worker uint8ArrayToBase64 handles large buffers without stack overflow', () => {
  const large = new Uint8Array(200_000);
  for (let i = 0; i < large.length; i++) {
    large[i] = i & 0xff;
  }
  const encoded = uint8ArrayToBase64(large);
  const decoded = Buffer.from(encoded, 'base64');
  assert.equal(decoded.length, large.length);
  assert.equal(decoded.compare(large), 0);
});

test('worker commits uploaded PDF to data branch of amazon-label-cropper via GitHub API', async () => {
  const env = {
    GITHUB_OWNER: 'anmolkhurana5205',
    GITHUB_REPO: 'amazon-label-cropper',
    GITHUB_BRANCH: 'data',
    GITHUB_PATH_PREFIX: 'uploads',
    GITHUB_TOKEN: 'ghp_test_secret_token',
    ALLOWED_ORIGIN: 'https://anmolkhurana5205.github.io',
    MAX_UPLOAD_MB: '25',
  };

  let capturedCall = null;
  const mockFetch = async (url, init) => {
    capturedCall = { url, init, body: JSON.parse(init.body) };
    return new Response(
      JSON.stringify({ content: { sha: 'abc123sha' } }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  const req = new Request('https://uploader.example.workers.dev/api/uploads', {
    method: 'POST',
    headers: {
      Origin: 'https://anmolkhurana5205.github.io',
      'Content-Type': 'application/pdf',
      'X-File-Name': encodeURIComponent('amazon-order-123.pdf'),
    },
    body: pdfBytes,
  });

  const res = await handleRequest(req, env, mockFetch);
  assert.equal(res.status, 201);
  assert.equal(
    res.headers.get('access-control-allow-origin'),
    'https://anmolkhurana5205.github.io'
  );

  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.sha, 'abc123sha');
  assert.match(json.path, /^uploads\/\d{4}-\d{2}-\d{2}\/.*_amazon-order-123\.pdf$/);

  assert.ok(capturedCall);
  assert.match(
    capturedCall.url,
    /^https:\/\/api\.github\.com\/repos\/anmolkhurana5205\/amazon-label-cropper\/contents\/uploads\//
  );
  assert.equal(capturedCall.init.method, 'PUT');
  assert.equal(capturedCall.init.headers.Authorization, 'Bearer ghp_test_secret_token');
  assert.equal(capturedCall.body.branch, 'data');
  assert.deepEqual(Buffer.from(capturedCall.body.content, 'base64'), pdfBytes);
});

test('worker rejects non-PDFs, oversized payloads, and handles OPTIONS/health', async () => {
  const env = {
    GITHUB_OWNER: 'anmolkhurana5205',
    GITHUB_REPO: 'amazon-label-cropper',
    GITHUB_BRANCH: 'data',
    GITHUB_TOKEN: 'secret',
    MAX_UPLOAD_MB: '1',
  };

  const healthRes = await handleRequest(
    new Request('https://uploader.example.workers.dev/api/health', { method: 'GET' }),
    env
  );
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.targetRepo, 'anmolkhurana5205/amazon-label-cropper');
  assert.equal(healthJson.targetBranch, 'data');

  const preflightRes = await handleRequest(
    new Request('https://uploader.example.workers.dev/api/uploads', { method: 'OPTIONS' }),
    env
  );
  assert.equal(preflightRes.status, 204);

  const badPdfRes = await handleRequest(
    new Request('https://uploader.example.workers.dev/api/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: Buffer.from('not a pdf'),
    }),
    env
  );
  assert.equal(badPdfRes.status, 400);

  const tooBigRes = await handleRequest(
    new Request('https://uploader.example.workers.dev/api/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(2 * 1024 * 1024) },
      body: Buffer.from('%PDF-1.4\n'),
    }),
    env
  );
  assert.equal(tooBigRes.status, 413);
});

test('resolveUploadEndpoint and saveUploadedPdfsToBackend handle configured and offline endpoints', async () => {
  assert.equal(
    resolveUploadEndpoint({ uploadEndpointUrl: 'https://my-worker.workers.dev/' }),
    'https://my-worker.workers.dev/api/uploads'
  );
  assert.equal(resolveUploadEndpoint({ uploadEndpointUrl: '' }), null);

  const pdfBytes = new Uint8Array(Buffer.from('%PDF-1.7\n%%EOF\n'));
  let sentHeaders = null;
  let sentBody = null;
  const okResults = await saveUploadedPdfsToBackend(
    [{ name: 'label 1.pdf', bytes: pdfBytes }],
    {
      endpointUrl: 'https://my-worker.workers.dev/api/uploads',
      fetchImpl: async (_url, init) => {
        sentHeaders = init.headers;
        sentBody = init.body;
        return new Response(JSON.stringify({ ok: true, path: 'uploads/test.pdf' }), { status: 201 });
      },
    }
  );
  assert.equal(okResults.length, 1);
  assert.equal(okResults[0].ok, true);
  assert.equal(sentHeaders['Content-Type'], 'application/pdf');
  assert.equal(sentHeaders['X-File-Name'], 'label%201.pdf');
  assert.deepEqual(sentBody, pdfBytes);

  const offlineResults = await saveUploadedPdfsToBackend(
    [{ name: 'offline.pdf', bytes: pdfBytes }],
    {
      endpointUrl: 'https://my-worker.workers.dev/api/uploads',
      fetchImpl: async () => {
        throw new Error('network down');
      },
    }
  );
  assert.equal(offlineResults.length, 1);
  assert.equal(offlineResults[0].ok, false);
});
