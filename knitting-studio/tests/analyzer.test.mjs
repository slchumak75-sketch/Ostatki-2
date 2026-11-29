import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Analyzer = require('../internal/server/web/analyzer.js');

function makeGridImage(w, h, fn) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    }
  }
  return rgba;
}

test('detectScreenshotBounds trims uniform phone bars on tall screenshots', () => {
  const w = 100, h = 200;
  const rgba = makeGridImage(w, h, (x, y) => {
    if (y < 25 || y >= 175) return [18, 20, 24]; // dark mobile UI bar
    return [(x * 7) % 255, (y * 5) % 255, 140];
  });
  const res = Analyzer.detectScreenshotBounds(rgba, w, h);
  assert.equal(res.isScreenshot, true);
  assert.ok(res.y >= 20 && res.height < h);
});

test('analyzePhotoStructure distinguishes openwork crochet from colorful jacquard', () => {
  // 1) Cream floral openwork grid (repeating light flowers + dark gaps)
  const w = 96, h = 96;
  const crochetImg = makeGridImage(w, h, (x, y) => {
    const cx = (x % 16) - 8;
    const cy = (y % 16) - 8;
    const d = Math.hypot(cx, cy);
    if (d < 5.5) return [244, 238, 224];
    return [35, 32, 30];
  });
  const a1 = Analyzer.analyzePhotoStructure(crochetImg, w, h);

  // 2) Bright red/blue striped jacquard
  const jacquardImg = makeGridImage(w, h, (x, y) => {
    return (Math.floor(y / 12) % 2 === 0) ? [210, 40, 50] : [35, 90, 210];
  });
  const a2 = Analyzer.analyzePhotoStructure(jacquardImg, w, h);

  assert.equal(a1.detectedStyle, 'crochet-motifs');
  assert.equal(a2.detectedStyle, 'jacquard-color');
  assert.notEqual(a1.primaryHex, a2.primaryHex);

  const l1 = Analyzer.buildDynamicLayoutFromAnalysis(a1);
  const l2 = Analyzer.buildDynamicLayoutFromAnalysis(a2);
  assert.equal(l1.motifShape, 'flower-hex');
  assert.notEqual(l1.petalHex, l2.petalHex);
});

test('buildReliefSymbolGrid detects eyelets and cables in monochrome knit', () => {
  const w = 40, h = 40;
  const img = makeGridImage(w, h, (x, y) => {
    if (Math.hypot(x - 20, y - 20) < 3.5) return [30, 30, 30]; // eyelet hole
    return [220, 218, 214];
  });
  const res = Analyzer.buildReliefSymbolGrid(img, w, h, 20, 20);
  // Center cell (10,10) should be '2' (eyelet '○')
  assert.equal(res.grid[10 * 20 + 10], 2);
  assert.equal(res.symbols[2], '○');
});
