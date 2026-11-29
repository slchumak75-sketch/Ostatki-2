(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PhotoAnalyzer = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function rgbToHex(r, g, b) {
    const h = n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
    return '#' + h(r) + h(g) + h(b);
  }

  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  /**
   * Определяет, является ли фото скриншотом телефона (однородные верхняя/нижняя полосы интерфейса),
   * и возвращает область чистого фото { x, y, width, height, isScreenshot }.
   */
  function detectScreenshotBounds(rgba, w, h) {
    if (w < 40 || h < 60) return { x: 0, y: 0, width: w, height: h, isScreenshot: false };

    const rowVariance = y => {
      let sum = 0, sumSq = 0, cnt = 0;
      const step = Math.max(1, Math.floor(w / 40));
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        const lum = luminance(rgba[i], rgba[i + 1], rgba[i + 2]);
        sum += lum;
        sumSq += lum * lum;
        cnt++;
      }
      const mean = sum / cnt;
      return Math.sqrt(Math.max(0, sumSq / cnt - mean * mean));
    };

    let top = 0;
    const maxTrimTop = Math.floor(h * 0.22);
    while (top < maxTrimTop && rowVariance(top) < 14) top++;

    let bottom = h - 1;
    const minTrimBot = Math.floor(h * 0.78);
    while (bottom > minTrimBot && rowVariance(bottom) < 14) bottom--;

    // Не обрезаем слишком агрессивно, если края просто однотонный фон
    const trimmedH = bottom - top + 1;
    const looksLikePhone = h / w >= 1.65 && (top > h * 0.05 || (h - 1 - bottom) > h * 0.05);
    if (!looksLikePhone || trimmedH < h * 0.4) {
      return { x: 0, y: 0, width: w, height: h, isScreenshot: h / w >= 1.65 };
    }
    return { x: 0, y: top, width: w, height: trimmedH, isScreenshot: true };
  }

  /**
   * Извлекает доминантные цвета пряжи из центральной/основной зоны изображения.
   */
  function extractDominantYarnColors(rgba, w, h, maxColors = 4) {
    // 5-bit quantized color histogram weighted toward center 70%
    const bins = new Map();
    const stepX = Math.max(1, Math.floor(w / 96));
    const stepY = Math.max(1, Math.floor(h / 96));

    for (let y = 0; y < h; y += stepY) {
      const cy = Math.abs(y / h - 0.5) * 2;
      for (let x = 0; x < w; x += stepX) {
        const cx = Math.abs(x / w - 0.5) * 2;
        const weight = (cx < 0.7 && cy < 0.7) ? 3 : 1;
        const i = (y * w + x) * 4;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const qr = r >> 4, qg = g >> 4, qb = b >> 4;
        const key = (qr << 8) | (qg << 4) | qb;
        let entry = bins.get(key);
        if (!entry) {
          entry = { r: 0, g: 0, b: 0, w: 0 };
          bins.set(key, entry);
        }
        entry.r += r * weight;
        entry.g += g * weight;
        entry.b += b * weight;
        entry.w += weight;
      }
    }

    const sorted = Array.from(bins.values())
      .map(e => ({
        rgb: [Math.round(e.r / e.w), Math.round(e.g / e.w), Math.round(e.b / e.w)],
        weight: e.w
      }))
      .sort((a, b) => b.weight - a.weight);

    const picked = [];
    for (const cand of sorted) {
      const tooClose = picked.some(p => {
        const dr = p.rgb[0] - cand.rgb[0];
        const dg = p.rgb[1] - cand.rgb[1];
        const db = p.rgb[2] - cand.rgb[2];
        return (dr * dr + dg * dg + db * db) < 1800; // ~42 RGB distance
      });
      if (!tooClose) {
        picked.push({
          rgb: cand.rgb,
          hex: rgbToHex(cand.rgb[0], cand.rgb[1], cand.rgb[2]),
          lum: luminance(cand.rgb[0], cand.rgb[1], cand.rgb[2]),
          weight: cand.weight
        });
        if (picked.length >= maxColors) break;
      }
    }
    if (picked.length === 0) {
      picked.push({ rgb: [245, 239, 226], hex: '#F5EFE2', lum: 238, weight: 1 });
    }
    return picked;
  }

  /**
   * Находит главный период повторения узора (в пикселях рабочего буфера) через автокорреляцию.
   */
  function findPeriod1D(profile, minLag, maxLag) {
    const n = profile.length;
    if (n < minLag * 2 + 2) return 0;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += profile[i];
    mean /= n;

    let denom = 0;
    for (let i = 0; i < n; i++) {
      const d = profile[i] - mean;
      denom += d * d;
    }
    if (denom < 1e-4) return 0;

    let bestLag = 0;
    let bestCorr = -1;
    const limit = Math.min(maxLag, Math.floor(n * 0.45));
    for (let lag = minLag; lag <= limit; lag++) {
      let num = 0;
      for (let i = 0; i < n - lag; i++) {
        num += (profile[i] - mean) * (profile[i + lag] - mean);
      }
      const corr = num / denom;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    return bestCorr > 0.12 ? bestLag : 0;
  }

  /**
   * Анализирует текстуру, цвета, ажурность и повторяемость узора на фото.
   */
  function analyzePhotoStructure(rgba, srcW, srcH) {
    // Сжимаем до 96px по большей стороне для быстрого и точного структурного анализа
    const scale = Math.min(1, 96 / Math.max(srcW, srcH));
    const aw = Math.max(16, Math.round(srcW * scale));
    const ah = Math.max(16, Math.round(srcH * scale));
    const gray = new Float32Array(aw * ah);
    const smallRgba = new Uint8ClampedArray(aw * ah * 4);

    let satSum = 0;
    let darkGaps = 0;
    let brightPixels = 0;
    let lumSum = 0;

    for (let y = 0; y < ah; y++) {
      const sy = Math.min(srcH - 1, Math.floor((y * srcH) / ah));
      for (let x = 0; x < aw; x++) {
        const sx = Math.min(srcW - 1, Math.floor((x * srcW) / aw));
        const si = (sy * srcW + sx) * 4;
        const r = rgba[si], g = rgba[si + 1], b = rgba[si + 2];
        const di = (y * aw + x) * 4;
        smallRgba[di] = r; smallRgba[di + 1] = g; smallRgba[di + 2] = b; smallRgba[di + 3] = 255;

        const lum = luminance(r, g, b);
        gray[y * aw + x] = lum;
        lumSum += lum;

        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        satSum += mx > 0 ? (mx - mn) / mx : 0;
      }
    }

    const avgLum = lumSum / (aw * ah);
    const avgSat = satSum / (aw * ah);

    // Считаем локальный контраст (дырочки/ажур vs плотное полотно) и Собель-градиент
    let edgeSum = 0;
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const i = y * aw + x;
        const gx = -gray[i - aw - 1] + gray[i - aw + 1] - 2 * gray[i - 1] + 2 * gray[i + 1] - gray[i + aw - 1] + gray[i + aw + 1];
        const gy = -gray[i - aw - 1] - 2 * gray[i - aw] - gray[i - aw + 1] + gray[i + aw - 1] + 2 * gray[i + aw] + gray[i + aw + 1];
        edgeSum += Math.hypot(gx, gy);
        if (gray[i] < avgLum - 32) darkGaps++;
        if (gray[i] > avgLum + 24) brightPixels++;
      }
    }
    const innerCount = Math.max(1, (aw - 2) * (ah - 2));
    const openworkRatio = darkGaps / innerCount;
    const edgeDensity = (edgeSum / innerCount) / 255;

    // Горизонтальный и вертикальный профили в центральной области для оценки периода раппорта
    const xProf = new Float32Array(aw);
    const yProf = new Float32Array(ah);
    for (let y = Math.floor(ah * 0.15); y < Math.floor(ah * 0.85); y++) {
      for (let x = Math.floor(aw * 0.15); x < Math.floor(aw * 0.85); x++) {
        const v = gray[y * aw + x];
        xProf[x] += v;
        yProf[y] += v;
      }
    }

    const periodX = findPeriod1D(xProf, 5, Math.floor(aw * 0.4)) || Math.max(8, Math.round(aw / 5));
    const periodY = findPeriod1D(yProf, 5, Math.floor(ah * 0.4)) || Math.max(8, Math.round(ah / 5));

    const dominantColors = extractDominantYarnColors(smallRgba, aw, ah, 5);
    const colorfulCount = dominantColors.filter(c => {
      const mx = Math.max(...c.rgb), mn = Math.min(...c.rgb);
      return (mx - mn) > 35;
    }).length;

    let detectedStyle = 'jacquard-color';
    let styleLabel = 'Цветной узор / Жаккард';
    if (openworkRatio > 0.16 && edgeDensity > 0.30) {
      detectedStyle = 'crochet-motifs';
      styleLabel = 'Ажурные мотивы / Сетка крючком';
    } else if (colorfulCount <= 1 && avgSat < 0.22) {
      detectedStyle = 'relief-cable';
      styleLabel = 'Рельефная вязка / Косы (однотонная)';
    } else if (dominantColors.length <= 2 && avgSat < 0.25) {
      detectedStyle = 'filet-contrast';
      styleLabel = 'Контрастный / Филейный узор';
    }

    const motifCols = clamp(Math.round(aw / periodX), 3, 10);
    const motifRows = clamp(Math.round(ah / periodY), 3, 10);

    // Выбираем основной цвет полотна (самый светлый/частый из топ-2) и контрастный/серединку
    const sortedByLum = dominantColors.slice().sort((a, b) => b.lum - a.lum);
    const primaryHex = dominantColors[0].hex;
    const secondaryHex = (dominantColors[1] && dominantColors[1].hex) || sortedByLum[sortedByLum.length - 1].hex;

    return {
      aw,
      ah,
      aspectRatio: Number((srcW / Math.max(1, srcH)).toFixed(2)),
      detectedStyle,
      styleLabel,
      openworkRatio: Number(openworkRatio.toFixed(2)),
      edgeDensity: Number(edgeDensity.toFixed(2)),
      avgSat: Number(avgSat.toFixed(2)),
      motifCols,
      motifRows,
      periodX,
      periodY,
      dominantColors,
      primaryHex,
      secondaryHex
    };
  }

  /**
   * Преобразует однотонное/рельефное/ажурное фото в сетку вязальных символов
   * (лицевая '|', изнаночная '—', накид/ажур '○', наклон влево '\', наклон вправо '/')
   * на основе градиентов Собеля и локальной яркости!
   */
  function buildReliefSymbolGrid(rgba, srcW, srcH, targetW, targetH) {
    const gray = new Float32Array(targetW * targetH);
    for (let ty = 0; ty < targetH; ty++) {
      const sy0 = Math.floor((ty * srcH) / targetH);
      const sy1 = Math.max(sy0 + 1, Math.floor(((ty + 1) * srcH) / targetH));
      for (let tx = 0; tx < targetW; tx++) {
        const sx0 = Math.floor((tx * srcW) / targetW);
        const sx1 = Math.max(sx0 + 1, Math.floor(((tx + 1) * srcW) / targetW));
        let sum = 0, cnt = 0;
        for (let sy = sy0; sy < sy1 && sy < srcH; sy++) {
          for (let sx = sx0; sx < sx1 && sx < srcW; sx++) {
            const i = (sy * srcW + sx) * 4;
            sum += luminance(rgba[i], rgba[i + 1], rgba[i + 2]);
            cnt++;
          }
        }
        gray[ty * targetW + tx] = cnt ? sum / cnt : 128;
      }
    }

    // 0: Лицевая ('|'), 1: Изнаночная ('—'), 2: Ажур/отверстие ('○'), 3: Скрещ. влево ('\'), 4: Скрещ. вправо ('/')
    const symbols = ['|', '—', '○', '\\', '/'];
    const palette = [
      { hex: '#F4F1EA', rgb: [244, 241, 234] },
      { hex: '#D8CFC2', rgb: [216, 207, 194] },
      { hex: '#4A5568', rgb: [74, 85, 104] },
      { hex: '#E3B27D', rgb: [227, 178, 125] },
      { hex: '#9BB7C9', rgb: [155, 183, 201] }
    ];

    const grid = new Int32Array(targetW * targetH);
    for (let y = 0; y < targetH; y++) {
      for (let x = 0; x < targetW; x++) {
        // Локальное среднее 5x5
        let localSum = 0, localCnt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= targetH) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= targetW) continue;
            localSum += gray[ny * targetW + nx];
            localCnt++;
          }
        }
        const localMean = localSum / localCnt;
        const val = gray[y * targetW + x];
        const xm = Math.max(0, x - 1), xp = Math.min(targetW - 1, x + 1);
        const ym = Math.max(0, y - 1), yp = Math.min(targetH - 1, y + 1);
        const gx = gray[y * targetW + xp] - gray[y * targetW + xm];
        const gy = gray[yp * targetW + x] - gray[ym * targetW + x];
        const grad = Math.hypot(gx, gy);

        if (val < localMean - 18) {
          grid[y * targetW + x] = 2; // Ажур / теневая дырочка '○'
        } else if (grad > 28) {
          grid[y * targetW + x] = (gx * gy >= 0) ? 3 : 4; // Диагональ жгута/переплетения '\' или '/'
        } else if (val < localMean - 4) {
          grid[y * targetW + x] = 1; // Изнаночная '—'
        } else {
          grid[y * targetW + x] = 0; // Лицевая '|'
        }
      }
    }
    return { grid, palette, symbols };
  }

  /**
   * Создаёт адаптивную раскладку мотивов/изделия по результатам анализа загруженного фото.
   */
  function buildDynamicLayoutFromAnalysis(analysis) {
    const cols = clamp(analysis.motifCols || 5, 3, 10);
    const rows = clamp(analysis.motifRows || 4, 3, 10);
    const motifShape = analysis.detectedStyle === 'crochet-motifs'
      ? 'flower-hex'
      : analysis.detectedStyle === 'filet-contrast'
        ? 'filet-square'
        : 'granny-square';

    const nodes = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        nodes.push({
          id: nodes.length + 1,
          col: c,
          row: r,
          zone: r === 0 ? 'bottom' : 'body',
          side: 'front'
        });
      }
    }

    const totalMotifs = nodes.length * 2; // перед + спинка по фото
    const motifSizeCm = 8.0;
    const widthCm = Math.round(cols * motifSizeCm);
    const heightCm = Math.round(rows * motifSizeCm * (motifShape === 'flower-hex' ? 0.88 : 1.0));
    const yarnGrams = Math.round(totalMotifs * 7.5);

    return {
      isPhotoDriven: true,
      motifShape,
      analysis,
      cols,
      rows,
      nodes,
      totalMotifs,
      widthCm,
      heightCm,
      yarnGrams,
      petalHex: analysis.primaryHex,
      centerHex: analysis.secondaryHex
    };
  }

  return {
    detectScreenshotBounds,
    extractDominantYarnColors,
    analyzePhotoStructure,
    buildReliefSymbolGrid,
    buildDynamicLayoutFromAnalysis
  };
});
