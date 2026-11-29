(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.KnittingEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KNITTING_SYMBOLS = [
    '·', '×', '○', '▲', '■', '◆', '★', '+',
    '/', '\\', '□', '●', '△', '◇', '▼', '=',
    '♠', '♣', '♥', '♦', '#', '@', '%', '&'
  ];

  const GAUGE_PRESETS = [
    { id: 'stockinette', name: 'Лицевая гладь (спицы)', stitchesPer10: 22, rowsPer10: 30, desc: 'Классика 22 п. × 30 р. (10×10 см)' },
    { id: 'jacquard', name: 'Жаккард (спицы)', stitchesPer10: 24, rowsPer10: 28, desc: 'Плотнее по ширине 24 п. × 28 р.' },
    { id: 'garter', name: 'Платочная вязка (спицы)', stitchesPer10: 20, rowsPer10: 38, desc: 'Сплюснутая по высоте 20 п. × 38 р.' },
    { id: 'sc_crochet', name: 'Столбики без накида (крючок)', stitchesPer10: 18, rowsPer10: 20, desc: 'Почти квадрат 18 п. × 20 р.' },
    { id: 'filet', name: 'Филейное вязание / 1:1', stitchesPer10: 10, rowsPer10: 10, desc: 'Ровная квадратная сетка 1:1' }
  ];

  const PALETTE_PRESETS = [
    { id: 'auto', name: 'Автоподбор из картинки', colors: [] },
    { id: 'nordic', name: 'Скандинавский жаккард (4 цв.)', colors: ['#F7F4ED', '#1F2D3D', '#C0392B', '#7A8B99'] },
    { id: 'bw_filet', name: 'Чёрно-белая / Филейная (2 цв.)', colors: ['#FFFFFF', '#1E1E1E'] },
    { id: 'pastel', name: 'Нежная пастель (6 цв.)', colors: ['#FFFDF8', '#F4C2C2', '#AED9E0', '#B8E0D2', '#F7DFAD', '#7B6D8D'] },
    { id: 'autumn', name: 'Тёплая осень (6 цв.)', colors: ['#F5EFE6', '#C85A32', '#E09F3E', '#540B0E', '#335C67', '#7F5539'] },
    { id: 'bright', name: 'Яркая интарсия (8 цв.)', colors: ['#FFFFFF', '#1D3557', '#E63946', '#F4A261', '#2A9D8F', '#E9C46A', '#6D597A', '#222222'] }
  ];

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function hexToRgb(hex) {
    const clean = String(hex || '#000000').replace('#', '').trim();
    const full = clean.length === 3
      ? clean.split('').map(c => c + c).join('')
      : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return [0, 0, 0];
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  function rgbToHex(r, g, b) {
    const toHex = n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
    return '#' + toHex(r) + toHex(g) + toHex(b);
  }

  function contrastTextColor(rgb) {
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return lum > 0.56 ? '#1A1A1A' : '#FFFFFF';
  }

  // sRGB [0..255] -> CIE L*a*b* (D65)
  function rgbToLab(r, g, b) {
    let sr = r / 255;
    let sg = g / 255;
    let sb = b / 255;
    sr = sr > 0.04045 ? Math.pow((sr + 0.055) / 1.055, 2.4) : sr / 12.92;
    sg = sg > 0.04045 ? Math.pow((sg + 0.055) / 1.055, 2.4) : sg / 12.92;
    sb = sb > 0.04045 ? Math.pow((sb + 0.055) / 1.055, 2.4) : sb / 12.92;

    const x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
    const y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.0721750) / 1.00000;
    const z = (sr * 0.0193339 + sg * 0.1191920 + sb * 0.9503041) / 1.08883;

    const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);

    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  function labDistanceSq(lab1, lab2) {
    const dl = lab1[0] - lab2[0];
    const da = lab1[1] - lab2[1];
    const db = lab1[2] - lab2[2];
    return dl * dl + da * da + db * db;
  }

  /**
   * Вычисляет целевое число рядов с учётом пропорций петли.
   * Если 10 см = S петель и R рядов, то высота одной петли = (10/R), ширина = (10/S).
   * Отношение высоты петли к ширине = S / R.
   * Поэтому чтобы сохранить реальные пропорции рисунка в см:
   *   targetRows = targetStitches * (srcH / srcW) * (rowsPer10 / stitchesPer10)
   */
  function computeTargetRows(srcW, srcH, targetStitches, stitchesPer10, rowsPer10) {
    if (!srcW || !srcH || !targetStitches) return 1;
    const s = Math.max(1, Number(stitchesPer10) || 22);
    const r = Math.max(1, Number(rowsPer10) || 30);
    const rows = Math.round(targetStitches * (srcH / srcW) * (r / s));
    return Math.max(1, rows);
  }

  /**
   * Ресемплинг исходного RGBA-изображения в сетку targetW × targetH с box-усреднением
   * и предварительной коррекцией яркости, контраста, насыщенности, отражения и инверсии.
   */
  function resampleRGBA(srcRgba, srcW, srcH, targetW, targetH, opts = {}) {
    const brightness = Number(opts.brightness || 0); // -100..100
    const contrast = Number(opts.contrast || 0);     // -100..100
    const saturation = Number(opts.saturation || 0); // -100..100
    const flipH = Boolean(opts.flipH);
    const invert = Boolean(opts.invert);
    const bgRgb = opts.bgRgb || [255, 255, 255];

    const cFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));
    const satFactor = 1 + saturation / 100;
    const out = new Uint8ClampedArray(targetW * targetH * 4);

    for (let ty = 0; ty < targetH; ty++) {
      const sy0 = Math.floor((ty * srcH) / targetH);
      const sy1 = Math.max(sy0 + 1, Math.floor(((ty + 1) * srcH) / targetH));

      for (let tx = 0; tx < targetW; tx++) {
        const srcTx = flipH ? (targetW - 1 - tx) : tx;
        const sx0 = Math.floor((srcTx * srcW) / targetW);
        const sx1 = Math.max(sx0 + 1, Math.floor(((srcTx + 1) * srcW) / targetW));

        let sumR = 0, sumG = 0, sumB = 0, count = 0;
        for (let sy = sy0; sy < sy1 && sy < srcH; sy++) {
          for (let sx = sx0; sx < sx1 && sx < srcW; sx++) {
            const idx = (sy * srcW + sx) * 4;
            const alpha = srcRgba[idx + 3] / 255;
            const r = srcRgba[idx] * alpha + bgRgb[0] * (1 - alpha);
            const g = srcRgba[idx + 1] * alpha + bgRgb[1] * (1 - alpha);
            const b = srcRgba[idx + 2] * alpha + bgRgb[2] * (1 - alpha);
            sumR += r;
            sumG += g;
            sumB += b;
            count++;
          }
        }

        let r = count ? sumR / count : bgRgb[0];
        let g = count ? sumG / count : bgRgb[1];
        let b = count ? sumB / count : bgRgb[2];

        // Brightness
        if (brightness !== 0) {
          const bShift = (brightness / 100) * 128;
          r += bShift;
          g += bShift;
          b += bShift;
        }
        // Contrast
        if (contrast !== 0) {
          r = cFactor * (r - 128) + 128;
          g = cFactor * (g - 128) + 128;
          b = cFactor * (b - 128) + 128;
        }
        // Saturation
        if (saturation !== 0) {
          const gray = 0.299 * r + 0.587 * g + 0.114 * b;
          r = gray + (r - gray) * satFactor;
          g = gray + (g - gray) * satFactor;
          b = gray + (b - gray) * satFactor;
        }
        // Invert
        if (invert) {
          r = 255 - r;
          g = 255 - g;
          b = 255 - b;
        }

        const outIdx = (ty * targetW + tx) * 4;
        out[outIdx] = clamp(Math.round(r), 0, 255);
        out[outIdx + 1] = clamp(Math.round(g), 0, 255);
        out[outIdx + 2] = clamp(Math.round(b), 0, 255);
        out[outIdx + 3] = 255;
      }
    }
    return out;
  }

  /**
   * Детерминированная K-Means++ квантизация в перцептивном пространстве CIE L*a*b*.
   * Если передана fixedPalette (массив [r,g,b] или hex), палитра фиксируется или дополняется до colorCount.
   */
  function quantizePalette(rgba, width, height, colorCount, fixedHexPalette = []) {
    const total = width * height;
    const k = clamp(Math.round(colorCount || 6), 2, 24);

    if (Array.isArray(fixedHexPalette) && fixedHexPalette.length >= 2) {
      return fixedHexPalette.slice(0, 24).map(hex => {
        const rgb = Array.isArray(hex) ? hex : hexToRgb(hex);
        return { rgb, lab: rgbToLab(rgb[0], rgb[1], rgb[2]), hex: rgbToHex(rgb[0], rgb[1], rgb[2]) };
      });
    }

    // Собираем уникальные/сжатые пиксели (чтобы ускорить при больших сетках)
    const step = total > 12000 ? Math.ceil(total / 12000) : 1;
    const samples = [];
    for (let i = 0; i < total; i += step) {
      const idx = i * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      samples.push({ rgb: [r, g, b], lab: rgbToLab(r, g, b) });
    }
    if (samples.length === 0) {
      return [{ rgb: [255, 255, 255], lab: rgbToLab(255, 255, 255), hex: '#FFFFFF' }];
    }

    // Детерминированная инициализация центроидов (Farthest-Point / K-Means++ без рандома)
    const centers = [];
    // Стартовый центроид — самый светлый или медианный по яркости пиксель
    let firstIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < samples.length; i++) {
      const lum = samples[i].lab[0];
      if (lum > bestScore) {
        bestScore = lum;
        firstIdx = i;
      }
    }
    centers.push({ rgb: [...samples[firstIdx].rgb], lab: [...samples[firstIdx].lab] });

    const minDists = new Float64Array(samples.length).fill(Infinity);
    while (centers.length < k && centers.length < samples.length) {
      const lastCenter = centers[centers.length - 1].lab;
      let farthestIdx = 0;
      let farthestDist = -1;
      for (let i = 0; i < samples.length; i++) {
        const d = labDistanceSq(samples[i].lab, lastCenter);
        if (d < minDists[i]) minDists[i] = d;
        if (minDists[i] > farthestDist) {
          farthestDist = minDists[i];
          farthestIdx = i;
        }
      }
      if (farthestDist <= 1e-4) break;
      centers.push({ rgb: [...samples[farthestIdx].rgb], lab: [...samples[farthestIdx].lab] });
    }

    // 12 итераций K-Means в CIE Lab + пересчёт RGB средних
    const assign = new Int32Array(samples.length);
    for (let iter = 0; iter < 12; iter++) {
      let changed = 0;
      const sumR = new Float64Array(centers.length);
      const sumG = new Float64Array(centers.length);
      const sumB = new Float64Array(centers.length);
      const counts = new Int32Array(centers.length);

      for (let i = 0; i < samples.length; i++) {
        const sLab = samples[i].lab;
        let bestC = 0;
        let bestD = Infinity;
        for (let c = 0; c < centers.length; c++) {
          const d = labDistanceSq(sLab, centers[c].lab);
          if (d < bestD) {
            bestD = d;
            bestC = c;
          }
        }
        if (assign[i] !== bestC) {
          assign[i] = bestC;
          changed++;
        }
        sumR[bestC] += samples[i].rgb[0];
        sumG[bestC] += samples[i].rgb[1];
        sumB[bestC] += samples[i].rgb[2];
        counts[bestC]++;
      }

      for (let c = 0; c < centers.length; c++) {
        if (counts[c] > 0) {
          const r = Math.round(sumR[c] / counts[c]);
          const g = Math.round(sumG[c] / counts[c]);
          const b = Math.round(sumB[c] / counts[c]);
          centers[c].rgb = [r, g, b];
          centers[c].lab = rgbToLab(r, g, b);
        }
      }
      if (changed === 0 && iter > 1) break;
    }

    // Сортируем палитру от самого светлого (обычно фон) к самому тёмному
    centers.sort((a, b) => b.lab[0] - a.lab[0]);
    return centers.map(c => ({
      rgb: c.rgb,
      lab: c.lab,
      hex: rgbToHex(c.rgb[0], c.rgb[1], c.rgb[2])
    }));
  }

  function findNearestPaletteIndex(r, g, b, palette) {
    const lab = rgbToLab(r, g, b);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const d = labDistanceSq(lab, palette[i].lab);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  const BAYER_4X4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5]
  ];

  /**
   * Преобразует RGBA в индексную сетку палитры (Int32Array длиной width*height)
   * с поддержкой дизеринга: 'none' | 'floyd-steinberg' | 'bayer'
   */
  function mapToPaletteGrid(rgba, width, height, palette, ditherMode = 'none', ditherStrength = 0.7) {
    const grid = new Int32Array(width * height);
    const strength = clamp(Number(ditherStrength ?? 0.7), 0, 1);

    if (ditherMode === 'bayer') {
      const spread = 48 * strength;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const threshold = (BAYER_4X4[y & 3][x & 3] / 16 - 0.5) * spread;
          const r = clamp(rgba[idx] + threshold, 0, 255);
          const g = clamp(rgba[idx + 1] + threshold, 0, 255);
          const b = clamp(rgba[idx + 2] + threshold, 0, 255);
          grid[y * width + x] = findNearestPaletteIndex(r, g, b, palette);
        }
      }
      return grid;
    }

    if (ditherMode === 'floyd-steinberg') {
      const buf = new Float32Array(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        buf[i * 3] = rgba[i * 4];
        buf[i * 3 + 1] = rgba[i * 4 + 1];
        buf[i * 3 + 2] = rgba[i * 4 + 2];
      }
      const diffuse = (nx, ny, er, eg, eb, w) => {
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) return;
        const p = (ny * width + nx) * 3;
        buf[p] += er * w;
        buf[p + 1] += eg * w;
        buf[p + 2] += eb * w;
      };

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = (y * width + x) * 3;
          const r = clamp(buf[p], 0, 255);
          const g = clamp(buf[p + 1], 0, 255);
          const b = clamp(buf[p + 2], 0, 255);
          const cIdx = findNearestPaletteIndex(r, g, b, palette);
          grid[y * width + x] = cIdx;

          const q = palette[cIdx].rgb;
          const er = (r - q[0]) * strength;
          const eg = (g - q[1]) * strength;
          const eb = (b - q[2]) * strength;

          diffuse(x + 1, y, er, eg, eb, 7 / 16);
          diffuse(x - 1, y + 1, er, eg, eb, 3 / 16);
          diffuse(x, y + 1, er, eg, eb, 5 / 16);
          diffuse(x + 1, y + 1, er, eg, eb, 1 / 16);
        }
      }
      return grid;
    }

    // Clean nearest-color mapping ('none')
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      grid[i] = findNearestPaletteIndex(rgba[idx], rgba[idx + 1], rgba[idx + 2], palette);
    }
    return grid;
  }

  /**
   * Удаляет одиночные изолированные петли (островки размером <= maxIsland),
   * заменяя их на самый частый соседний цвет. Очень полезно для чистого жаккарда!
   */
  function despeckleGrid(grid, width, height, maxIsland = 1) {
    if (maxIsland <= 0) return new Int32Array(grid);
    const out = new Int32Array(grid);
    const visited = new Uint8Array(width * height);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const start = y * width + x;
        if (visited[start]) continue;

        const color = out[start];
        const comp = [start];
        const queue = [start];
        visited[start] = 1;

        const neighborCounts = new Map();
        while (queue.length > 0) {
          const cur = queue.pop();
          const cx = cur % width;
          const cy = Math.floor(cur / width);

          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
            const nIdx = ny * width + nx;
            if (out[nIdx] === color) {
              if (!visited[nIdx]) {
                visited[nIdx] = 1;
                comp.push(nIdx);
                queue.push(nIdx);
              }
            } else {
              neighborCounts.set(out[nIdx], (neighborCounts.get(out[nIdx]) || 0) + 1);
            }
          }
          if (comp.length > maxIsland + 4) break;
        }

        if (comp.length <= maxIsland && neighborCounts.size > 0) {
          let bestColor = color;
          let bestCnt = -1;
          for (const [nc, cnt] of neighborCounts.entries()) {
            if (cnt > bestCnt) {
              bestCnt = cnt;
              bestColor = nc;
            }
          }
          for (const cell of comp) {
            out[cell] = bestColor;
          }
        }
      }
    }
    return out;
  }

  function floodFill(grid, width, height, startX, startY, newColor) {
    if (startX < 0 || startX >= width || startY < 0 || startY >= height) return new Int32Array(grid);
    const out = new Int32Array(grid);
    const target = out[startY * width + startX];
    if (target === newColor) return out;

    const stack = [[startX, startY]];
    while (stack.length > 0) {
      const [x, y] = stack.pop();
      const idx = y * width + x;
      if (out[idx] !== target) continue;
      out[idx] = newColor;
      if (x > 0) stack.push([x - 1, y]);
      if (x + 1 < width) stack.push([x + 1, y]);
      if (y > 0) stack.push([x, y - 1]);
      if (y + 1 < height) stack.push([x, y + 1]);
    }
    return out;
  }

  function mirrorGridH(grid, width, height) {
    const out = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        out[y * width + (width - 1 - x)] = grid[y * width + x];
      }
    }
    return out;
  }

  function mirrorGridV(grid, width, height) {
    const out = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        out[(height - 1 - y) * width + x] = grid[y * width + x];
      }
    }
    return out;
  }

  function shiftGrid(grid, width, height, dx, dy) {
    const out = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      const sy = ((y - dy) % height + height) % height;
      for (let x = 0; x < width; x++) {
        const sx = ((x - dx) % width + width) % width;
        out[y * width + x] = grid[sy * width + sx];
      }
    }
    return out;
  }

  /**
   * Удаляет неиспользуемые цвета или объединяет цвет fromIdx в toIdx, возвращая { grid, palette }.
   */
  function mergePaletteColors(grid, palette, fromIdx, toIdx) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= palette.length || toIdx >= palette.length) {
      return { grid: new Int32Array(grid), palette: palette.slice() };
    }
    const newPalette = palette.filter((_, i) => i !== fromIdx);
    const remap = new Int32Array(palette.length);
    let next = 0;
    for (let i = 0; i < palette.length; i++) {
      if (i === fromIdx) continue;
      remap[i] = next++;
    }
    remap[fromIdx] = remap[toIdx];

    const newGrid = new Int32Array(grid.length);
    for (let i = 0; i < grid.length; i++) {
      newGrid[i] = remap[grid[i]] ?? 0;
    }
    return { grid: newGrid, palette: newPalette };
  }

  /**
   * Полный конвейер: RGBA изображение -> { width, height, palette, grid }
   */
  function imageToKnittingChart(srcRgba, srcW, srcH, options = {}) {
    const targetW = clamp(Math.round(options.targetWidth || 60), 4, 300);
    const sPer10 = Number(options.stitchesPer10 || 22);
    const rPer10 = Number(options.rowsPer10 || 30);
    const targetH = options.lockAspect === false && options.targetHeight
      ? clamp(Math.round(options.targetHeight), 4, 300)
      : clamp(computeTargetRows(srcW, srcH, targetW, sPer10, rPer10), 4, 300);

    const resampled = resampleRGBA(srcRgba, srcW, srcH, targetW, targetH, options);
    const palette = quantizePalette(resampled, targetW, targetH, options.colorCount || 6, options.fixedPalette || []);
    let grid = mapToPaletteGrid(resampled, targetW, targetH, palette, options.ditherMode || 'none', options.ditherStrength ?? 0.7);

    if (options.despeckle > 0) {
      grid = despeckleGrid(grid, targetW, targetH, options.despeckle);
    }

    return {
      width: targetW,
      height: targetH,
      palette,
      grid
    };
  }

  /**
   * Аналитика схемы: число петель каждого цвета, %, физический размер, максимальная протяжка.
   */
  function analyzeChart(grid, width, height, palette, stitchesPer10 = 22, rowsPer10 = 30) {
    const total = width * height;
    const counts = new Int32Array(palette.length);
    const maxFloat = new Int32Array(palette.length);

    for (let y = 0; y < height; y++) {
      let curColor = -1;
      let runLen = 0;
      for (let x = 0; x < width; x++) {
        const c = grid[y * width + x];
        if (c >= 0 && c < counts.length) counts[c]++;
        if (c === curColor) {
          runLen++;
        } else {
          if (curColor >= 0 && runLen > maxFloat[curColor]) {
            maxFloat[curColor] = runLen;
          }
          curColor = c;
          runLen = 1;
        }
      }
      if (curColor >= 0 && runLen > maxFloat[curColor]) {
        maxFloat[curColor] = runLen;
      }
    }

    // Длинные протяжки в жаккарде (когда цвет НЕ используется дольше 5 петель подряд)
    let longestGap = 0;
    for (let y = 0; y < height; y++) {
      const rowColors = new Set();
      for (let x = 0; x < width; x++) rowColors.add(grid[y * width + x]);
      if (rowColors.size <= 1) continue;
      for (const c of rowColors) {
        let gap = 0;
        for (let x = 0; x < width; x++) {
          if (grid[y * width + x] === c) {
            if (gap > longestGap) longestGap = gap;
            gap = 0;
          } else {
            gap++;
          }
        }
        if (gap > longestGap) longestGap = gap;
      }
    }

    const colors = palette.map((p, idx) => ({
      index: idx,
      hex: p.hex || rgbToHex(p.rgb[0], p.rgb[1], p.rgb[2]),
      symbol: KNITTING_SYMBOLS[idx % KNITTING_SYMBOLS.length],
      count: counts[idx],
      percent: total ? Number(((counts[idx] * 100) / total).toFixed(1)) : 0,
      maxRun: maxFloat[idx]
    }));

    return {
      totalStitches: total,
      widthCm: Number(((width * 10) / Math.max(1, stitchesPer10)).toFixed(1)),
      heightCm: Number(((height * 10) / Math.max(1, rowsPer10)).toFixed(1)),
      longestFloatGap: longestGap,
      colors
    };
  }

  /**
   * Генерирует порядовую инструкцию для вязания (от 1-го ряда снизу вверх или сверху вниз).
   */
  function generateRowInstructions(grid, width, height, palette, opts = {}) {
    const bottomUp = opts.bottomUp !== false;
    const flatAlternating = opts.flatAlternating !== false;
    const rows = [];

    for (let r = 1; r <= height; r++) {
      const y = bottomUp ? (height - r) : (r - 1);
      const isRightToLeft = !flatAlternating || (r % 2 === 1);
      const directionLabel = isRightToLeft ? 'справа налево (лиц.)' : 'слева направо (изн.)';

      const runs = [];
      for (let step = 0; step < width; step++) {
        const x = isRightToLeft ? (width - 1 - step) : step;
        const cIdx = grid[y * width + x];
        if (runs.length > 0 && runs[runs.length - 1].colorIndex === cIdx) {
          runs[runs.length - 1].count++;
        } else {
          const p = palette[cIdx] || { hex: '#000000' };
          runs.push({
            colorIndex: cIdx,
            hex: p.hex,
            symbol: KNITTING_SYMBOLS[cIdx % KNITTING_SYMBOLS.length],
            count: 1
          });
        }
      }

      const text = runs.map(run => `${run.count}×[${run.symbol}]`).join(', ');
      rows.push({
        rowNumber: r,
        gridY: y,
        isRightToLeft,
        directionLabel,
        runs,
        text
      });
    }
    return rows;
  }

  /**
   * Процедурные тестовые картинки (RGBA buffer) для мгновенного старта без загрузки файла.
   */
  function generateSampleRGBA(sampleId) {
    const w = 128;
    const h = 128;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const setPx = (x, y, r, g, b) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const i = (y * w + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    };
    const fill = (r, g, b) => {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) setPx(x, y, r, g, b);
    };

    if (sampleId === 'snowflake') {
      fill(27, 45, 72);
      const cx = 64, cy = 64;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x - cx, dy = y - cy;
          const dist = Math.hypot(dx, dy);
          if (dist > 54) continue;
          const angle = Math.atan2(dy, dx);
          const sector = Math.abs(((angle + Math.PI) % (Math.PI / 3)) - Math.PI / 6);
          const armDist = dist * Math.sin(sector);
          const branch1 = Math.abs(dist - 24) < 3.5 && armDist < 12;
          const branch2 = Math.abs(dist - 40) < 3.5 && armDist < 18;
          if (armDist < 3.2 || dist < 9 || branch1 || branch2) {
            setPx(x, y, 245, 247, 250);
          } else if (dist > 46 && dist < 51) {
            setPx(x, y, 130, 175, 215);
          }
        }
      }
    } else if (sampleId === 'cat') {
      fill(244, 236, 224);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x - 64, dy = y - 70;
          // Head circle
          const inHead = (dx * dx) / (36 * 36) + (dy * dy) / (32 * 32) <= 1;
          // Ears
          const inLeftEar = y >= 22 && y <= 55 && x >= 30 && x <= 54 && (y - 22) >= Math.abs(x - 38) * 1.4;
          const inRightEar = y >= 22 && y <= 55 && x >= 74 && x <= 98 && (y - 22) >= Math.abs(x - 90) * 1.4;
          if (inHead || inLeftEar || inRightEar) {
            setPx(x, y, 52, 58, 68);
          }
          // Inner ears
          if ((y >= 30 && y <= 46 && Math.abs(x - 39) * 1.6 <= (y - 30)) ||
              (y >= 30 && y <= 46 && Math.abs(x - 89) * 1.6 <= (y - 30))) {
            setPx(x, y, 226, 138, 132);
          }
          // Eyes
          if (Math.hypot(x - 50, y - 66) < 6 || Math.hypot(x - 78, y - 66) < 6) {
            setPx(x, y, 238, 198, 72);
          }
          if (Math.hypot(x - 50, y - 66) < 2.6 || Math.hypot(x - 78, y - 66) < 2.6) {
            setPx(x, y, 22, 24, 28);
          }
          // Nose
          if (Math.abs(x - 64) <= (80 - y) * 0.8 && y >= 74 && y <= 80) {
            setPx(x, y, 232, 120, 125);
          }
          // Scarf
          if (y >= 98 && y <= 114 && Math.abs(x - 64) < 30) {
            setPx(x, y, 196, 62, 52);
          }
        }
      }
    } else if (sampleId === 'fox') {
      fill(236, 242, 234);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = Math.abs(x - 64);
          // Fox face diamond/triangle
          if (y >= 40 && y <= 98 && dx <= 40 - Math.abs(y - 62) * 0.85) {
            setPx(x, y, 216, 98, 42);
            if (y > 68 && dx > (y - 68) * 0.45) {
              setPx(x, y, 252, 248, 242);
            }
          }
          // Ears
          if (y >= 20 && y <= 48 && Math.abs(x - 36) <= (y - 20) * 0.55) setPx(x, y, 216, 98, 42);
          if (y >= 20 && y <= 48 && Math.abs(x - 92) <= (y - 20) * 0.55) setPx(x, y, 216, 98, 42);
          if (y >= 20 && y <= 31 && (Math.abs(x - 36) <= 5 || Math.abs(x - 92) <= 5)) setPx(x, y, 42, 38, 36);
          // Eyes & Nose
          if (Math.hypot(x - 48, y - 62) < 4 || Math.hypot(x - 80, y - 62) < 4) setPx(x, y, 32, 30, 30);
          if (Math.hypot(x - 64, y - 94) < 5) setPx(x, y, 32, 30, 30);
        }
      }
    } else {
      // Heart motif
      fill(248, 243, 235);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const nx = (x - 64) / 38;
          const ny = -(y - 60) / 38;
          const eq = Math.pow(nx * nx + ny * ny - 1, 3) - nx * nx * ny * ny * ny;
          if (eq <= 0) {
            setPx(x, y, 198, 54, 58);
          }
        }
      }
    }
    return { width: w, height: h, rgba };
  }

  return {
    KNITTING_SYMBOLS,
    GAUGE_PRESETS,
    PALETTE_PRESETS,
    hexToRgb,
    rgbToHex,
    contrastTextColor,
    rgbToLab,
    labDistanceSq,
    computeTargetRows,
    resampleRGBA,
    quantizePalette,
    mapToPaletteGrid,
    despeckleGrid,
    floodFill,
    mirrorGridH,
    mirrorGridV,
    shiftGrid,
    mergePaletteColors,
    imageToKnittingChart,
    analyzeChart,
    generateRowInstructions,
    generateSampleRGBA
  };
});
