import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCreateApiKeyUrl, canOpenBrowser } from '../src/utils/browser.js';

test('buildCreateApiKeyUrl includes tab, create, source, and utm_source', () => {
  assert.equal(
    buildCreateApiKeyUrl(),
    'https://adaptionlabs.ai/app/settings?tab=api_keys&create=1&source=adapter&utm_source=adapter',
  );
  assert.equal(
    buildCreateApiKeyUrl('custom'),
    'https://adaptionlabs.ai/app/settings?tab=api_keys&create=1&source=custom&utm_source=custom',
  );
});

test('canOpenBrowser disables browser launch in SSH, CI, and headless Linux', () => {
  assert.equal(canOpenBrowser({}, 'darwin'), true);
  assert.equal(canOpenBrowser({ SSH_CONNECTION: '1 2 3 4' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ SSH_TTY: '/dev/pts/0' }, 'darwin'), false);
  assert.equal(canOpenBrowser({ CI: 'true' }, 'darwin'), false);
  assert.equal(canOpenBrowser({}, 'linux'), false);
  assert.equal(canOpenBrowser({ DISPLAY: ':0' }, 'linux'), true);
  assert.equal(canOpenBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), true);
});
