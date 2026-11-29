import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Motif = require('../internal/server/web/motif.js');

test('generateHoboBagLayout computes 38 motifs for standard photo-matched hobo bag', () => {
  const layout = Motif.generateHoboBagLayout('hobo_standard');
  // 10 cols * 3 bodyRows = 30 + (2+1+1)*2 straps = 8 => 38 motifs
  assert.equal(layout.totalMotifs, 38);
  assert.equal(layout.nodes.filter(n => n.side === 'front').length, 19);
  assert.equal(layout.nodes.filter(n => n.side === 'back').length, 19);
  assert.ok(layout.edges.some(e => e.type === 'bottom-fold'));
  assert.ok(layout.edges.some(e => e.type === 'ring-seam'));
  assert.ok(layout.edges.some(e => e.type === 'shoulder-join'));
});

test('generateHoboBagLayout supports compact and large presets', () => {
  const compact = Motif.generateHoboBagLayout('hobo_compact');
  // 8 * 2 + (2+2+1)*2 = 16 + 10 = 26
  assert.equal(compact.totalMotifs, 26);

  const large = Motif.generateHoboBagLayout('hobo_large');
  // 12 * 3 + (3+2+2+1)*2 = 36 + 16 = 52
  assert.equal(large.totalMotifs, 52);
});

test('generateBagTextInstructions outputs full motif and assembly guide', () => {
  const layout = Motif.generateHoboBagLayout('hobo_standard');
  const txt = Motif.generateBagTextInstructions(layout, '#F5EFE2', '#D9C8B0');
  assert.match(txt, /Всего мотивов: 38 шт\./);
  assert.match(txt, /12 СБН/);
  assert.match(txt, /СБОРКА СУМКИ-ХОБО/);
});
