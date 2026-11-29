import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Preview3D = require('../internal/server/web/preview3d.js');

test('extractContourCutout isolates pixels inside polygon and clears outside', () => {
  const w = 40, h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 200;
    rgba[i * 4 + 1] = 80;
    rgba[i * 4 + 2] = 60;
    rgba[i * 4 + 3] = 255;
  }
  const poly = [
    { x: 0.25, y: 0.25 },
    { x: 0.75, y: 0.25 },
    { x: 0.75, y: 0.75 },
    { x: 0.25, y: 0.75 }
  ];
  const cut = Preview3D.extractContourCutout(rgba, w, h, poly, [250, 247, 242]);
  assert.ok(cut.width < w && cut.height < h);
  // Corner of bounding box (outside pad or near edge) vs center inside
  const cx = Math.floor(cut.width / 2), cy = Math.floor(cut.height / 2);
  const centerAlpha = cut.rgba[(cy * cut.width + cx) * 4 + 3];
  assert.equal(centerAlpha, 255);
  assert.equal(cut.rgba[3], 0); // top-left padding pixel outside polygon is transparent
});

test('buildGarmentMesh generates valid geometry for all 4 shapes', () => {
  for (const shape of ['bag', 'sweater', 'cushion', 'scarf']) {
    const quads = Preview3D.buildGarmentMesh(shape);
    assert.ok(quads.length > 200, `${shape} should have >200 quads`);
  }
});
