import assert from 'node:assert/strict';
import test from 'node:test';
import { detectColorLevel, fg, PALETTE, renderAdaptionHeader } from '../src/theme.js';

test('detectColorLevel respects NO_COLOR and truecolor terminals', () => {
  assert.equal(detectColorLevel({ NO_COLOR: '1' } as NodeJS.ProcessEnv, true), 'none');
  assert.equal(detectColorLevel({ COLORTERM: 'truecolor' } as NodeJS.ProcessEnv, true), 'truecolor');
  assert.equal(detectColorLevel({ TERM: 'xterm-256color' } as NodeJS.ProcessEnv, true), '256');
  assert.equal(detectColorLevel({} as NodeJS.ProcessEnv, false), 'none');
});

test('fg renders truecolor, 256-color, or plain text based on level', () => {
  assert.equal(fg(PALETTE.sky, 'hi', 'none'), 'hi');
  assert.equal(fg(PALETTE.sky, 'hi', 'truecolor'), '\x1b[38;2;133;201;238mhi\x1b[39m');
  assert.match(fg(PALETTE.sky, 'hi', '256'), /^\x1b\[38;5;\d+mhi\x1b\[39m$/);
});

test('renderAdaptionHeader uses lowercase adaption wordmark and tagline', () => {
  const header = renderAdaptionHeader('0.1.0', 'Connect coding agents to Adaption Inference.');
  assert.match(header, /adaption/);
  assert.match(header, /adapter/);
  assert.doesNotMatch(header, /ADAPTION ADAPTER/);
});
