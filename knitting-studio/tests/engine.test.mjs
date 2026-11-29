import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Engine = require('../internal/server/web/engine.js');

test('computeTargetRows preserves real cm proportions from gauge', () => {
  // 100x100 square photo, gauge 22 st x 30 rows per 10 cm, width 44 stitches (= 20 cm)
  // Expect height 20 cm = 60 rows!
  const rows = Engine.computeTargetRows(100, 100, 44, 22, 30);
  assert.equal(rows, 60);

  // Square 1:1 filet gauge -> 44x44
  const filetRows = Engine.computeTargetRows(100, 100, 44, 10, 10);
  assert.equal(filetRows, 44);
});

test('rgbToLab and labDistanceSq order perceptual similarity correctly', () => {
  const red = Engine.rgbToLab(220, 40, 40);
  const darkRed = Engine.rgbToLab(180, 35, 35);
  const blue = Engine.rgbToLab(30, 60, 220);

  assert.ok(Engine.labDistanceSq(red, darkRed) < Engine.labDistanceSq(red, blue));
});

test('imageToKnittingChart converts procedural sample accurately', () => {
  const sample = Engine.generateSampleRGBA('snowflake');
  const chart = Engine.imageToKnittingChart(sample.rgba, sample.width, sample.height, {
    targetWidth: 40,
    stitchesPer10: 22,
    rowsPer10: 30,
    colorCount: 3,
    ditherMode: 'none',
    despeckle: 1
  });

  assert.equal(chart.width, 40);
  assert.equal(chart.height, 55); // round(40 * 1 * 30/22) = 55
  assert.equal(chart.palette.length, 3);
  assert.equal(chart.grid.length, 40 * 55);
  for (const cell of chart.grid) {
    assert.ok(cell >= 0 && cell < chart.palette.length);
  }
});

test('despeckleGrid removes isolated 1-stitch island', () => {
  const w = 3, h = 3;
  // All 0 except center (1,1) is 1
  const grid = new Int32Array([
    0, 0, 0,
    0, 1, 0,
    0, 0, 0
  ]);
  const clean = Engine.despeckleGrid(grid, w, h, 1);
  assert.equal(clean[4], 0);
});

test('floodFill replaces connected region only', () => {
  const w = 4, h = 4;
  const grid = new Int32Array([
    0, 0, 1, 1,
    0, 0, 1, 1,
    1, 1, 0, 0,
    1, 1, 0, 0
  ]);
  const filled = Engine.floodFill(grid, w, h, 0, 0, 2);
  assert.deepEqual(Array.from(filled), [
    2, 2, 1, 1,
    2, 2, 1, 1,
    1, 1, 0, 0,
    1, 1, 0, 0
  ]);
});

test('mergePaletteColors remaps indices cleanly', () => {
  const palette = [
    { hex: '#FFFFFF', rgb: [255, 255, 255] },
    { hex: '#FF0000', rgb: [255, 0, 0] },
    { hex: '#0000FF', rgb: [0, 0, 255] }
  ];
  const grid = new Int32Array([0, 1, 2, 1]);
  const merged = Engine.mergePaletteColors(grid, palette, 2, 1);
  assert.equal(merged.palette.length, 2);
  assert.deepEqual(Array.from(merged.grid), [0, 1, 1, 1]);
});

test('analyzeChart & generateRowInstructions follow knitting conventions', () => {
  const palette = [
    { hex: '#FFFFFF', rgb: [255, 255, 255] },
    { hex: '#000000', rgb: [0, 0, 0] }
  ];
  // 4x2 chart: top row [0,0,1,1], bottom row [1,0,0,0]
  const grid = new Int32Array([
    0, 0, 1, 1,
    1, 0, 0, 0
  ]);
  const stats = Engine.analyzeChart(grid, 4, 2, palette, 20, 20);
  assert.equal(stats.totalStitches, 8);
  assert.equal(stats.widthCm, 2.0);
  assert.equal(stats.heightCm, 1.0);
  assert.equal(stats.colors[0].count, 5);
  assert.equal(stats.colors[1].count, 3);

  // Bottom-up flat alternating:
  // Row 1 (bottom, right-to-left): indices 3,2,1,0 -> [0, 0, 0, 1] -> 3×[·], 1×[×]
  // Row 2 (top, left-to-right): indices 0,1,2,3 -> [0, 0, 1, 1] -> 2×[·], 2×[×]
  const rows = Engine.generateRowInstructions(grid, 4, 2, palette, {
    bottomUp: true,
    flatAlternating: true
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rowNumber, 1);
  assert.equal(rows[0].isRightToLeft, true);
  assert.equal(rows[0].runs[0].count, 3);
  assert.equal(rows[0].runs[1].count, 1);

  assert.equal(rows[1].rowNumber, 2);
  assert.equal(rows[1].isRightToLeft, false);
  assert.equal(rows[1].runs[0].count, 2);
  assert.equal(rows[1].runs[1].count, 2);
});
