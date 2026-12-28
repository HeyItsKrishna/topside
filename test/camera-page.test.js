'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const {
  DEFAULT_MAX_LONG_SIDE,
  computeTargetDimensions,
  formatByteSize,
} = require('../public/image-utils');

describe('image-utils browser resize helpers', () => {
  it('resizes landscape photos so the long side is 1600 px while preserving aspect ratio', () => {
    const result = computeTargetDimensions(4032, 3024, DEFAULT_MAX_LONG_SIDE);
    assert.deepEqual(result, { width: 1600, height: 1200, resized: true });
  });

  it('resizes portrait photos so the long side is 1600 px while preserving aspect ratio', () => {
    const result = computeTargetDimensions(3000, 4000, DEFAULT_MAX_LONG_SIDE);
    assert.deepEqual(result, { width: 1200, height: 1600, resized: true });
  });

  it('resizes square photos larger than 1600 px to 1600 x 1600', () => {
    const result = computeTargetDimensions(2400, 2400, DEFAULT_MAX_LONG_SIDE);
    assert.deepEqual(result, { width: 1600, height: 1600, resized: true });
  });

  it('does not upscale images already at or under 1600 px on the long side', () => {
    const result = computeTargetDimensions(1280, 720, DEFAULT_MAX_LONG_SIDE);
    assert.deepEqual(result, { width: 1280, height: 720, resized: false });
  });

  it('rejects non-positive or non-finite dimensions', () => {
    assert.throws(() => computeTargetDimensions(0, 1000), RangeError);
    assert.throws(() => computeTargetDimensions(1000, -10), RangeError);
    assert.throws(() => computeTargetDimensions(Number.NaN, 1000), RangeError);
    assert.throws(() => computeTargetDimensions(1000, 1000, 0), RangeError);
  });

  it('formats byte sizes cleanly across B, KB, and MB', () => {
    assert.equal(formatByteSize(512), '512 B');
    assert.equal(formatByteSize(153600), '150.0 KB (153,600 bytes)');
    assert.equal(formatByteSize(2 * 1024 * 1024), '2.00 MB (2,097,152 bytes)');
    assert.throws(() => formatByteSize(-1), RangeError);
  });
});

describe('In-app camera page and static assets', () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves GET /camera with live video, canvas, capture, retake, and retry controls and no file picker', async () => {
    const res = await fetch(`${baseUrl}/camera`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);

    const html = await res.text();
    assert.match(html, /<video\b[^>]*id="camera-video"/);
    assert.match(html, /<canvas\b[^>]*id="capture-canvas"/);
    assert.match(html, /id="capture-btn"/);
    assert.match(html, /id="retake-btn"/);
    assert.match(html, /id="retry-btn"/);
    assert.match(html, /<section id="firestore-section"[^>]*\bhidden\b/);

    // Enforce strict camera-only policy: zero file inputs anywhere in HTML
    assert.doesNotMatch(html, /<input\b/i);
    assert.doesNotMatch(html, /type\s*=\s*["']?file["']?/i);
  });

  it('serves static HTML, CSS, and JS assets without file-picker fallbacks or prohibited wording', async () => {
    const prohibitedPattern = new RegExp('\\b' + 'sa' + 'fe\\b', 'i');
    const paths = [
      '/',
      '/camera',
      '/crew',
      '/supervisor',
      '/styles.css',
      '/image-utils.js',
      '/app.js',
      '/home.js',
      '/crew.js',
      '/supervisor.js',
      '/health',
      '/api/features',
    ];

    for (const assetPath of paths) {
      const res = await fetch(`${baseUrl}${assetPath}`);
      assert.equal(res.status, 200, `Expected HTTP 200 for ${assetPath}`);
      const text = await res.text();

      assert.doesNotMatch(
        text,
        prohibitedPattern,
        `Prohibited wording must not appear in ${assetPath}`
      );

      if (
        assetPath === '/' ||
        assetPath === '/camera' ||
        assetPath === '/crew' ||
        assetPath === '/supervisor' ||
        assetPath.endsWith('.js')
      ) {
        assert.doesNotMatch(
          text,
          /type\s*=\s*["']?file["']?/i,
          `File input must not appear in ${assetPath}`
        );
      }
    }
  });
});
