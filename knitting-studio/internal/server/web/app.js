(function () {
  'use strict';

  const E = window.KnittingEngine;
  const M = window.MotifEngine;
  const A = window.PhotoAnalyzer;
  const P3D = window.Preview3D;

  const state = {
    appMode: 'photo',
    projectId: '',
    projectTitle: 'Скандинавская снежинка',
    origWidth: 0,
    origHeight: 0,
    origRgba: null,
    isCropped: false,
    srcWidth: 0,
    srcHeight: 0,
    srcRgba: null,
    hasUserUploadedPhoto: false,
    photoAnalysis: null,
    reliefData: null,
    contourRgba: null,
    contourWidth: 0,
    contourHeight: 0,
    contourPoly: [],

    model3d: {
      shape: 'bag',
      wrapMode: 'repeat',
      relief: 0.55,
      baseHex: '#EDE5D8',
      yawDeg: 0,
      pitchDeg: 10
    },

    motif: {
      presetId: 'auto_photo',
      petalHex: '#F5EFE2',
      centerHex: '#D9C8B0',
      showNums: true,
      showSeams: true
    },

    // Chart data
    width: 60,
    height: 82,
    palette: [],
    grid: new Int32Array(0),

    // Settings
    stitchesPer10: 22,
    rowsPer10: 30,
    lockAspect: true,
    colorCount: 4,
    palettePresetId: 'auto',
    ditherMode: 'none',
    despeckle: 1,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    flipH: false,
    invert: false,

    // View & Editor
    tool: 'brush',
    activeColorIdx: 0,
    viewMode: 'color-symbol',
    showGrid: true,
    bottomUp: true,
    flatMode: true,
    showRef: true,

    // Viewport transform
    zoom: 1,
    baseCellW: 16,
    panX: 40,
    panY: 40,

    // Tracker
    trackerActive: false,
    currentRow: 1,

    // Undo / Redo
    history: [],
    redoStack: [],
    hasManualEdits: false,
    desktopMode: false
  };

  // DOM refs
  const $ = id => document.getElementById(id);
  const canvas = $('chartCanvas');
  const ctx = canvas.getContext('2d');
  const refCanvas = $('refCanvas');
  const refCtx = refCanvas.getContext('2d');
  const stage = $('canvasStage');

  let isPointerDown = false;
  let isPanning = false;
  let panStart = { x: 0, y: 0, origX: 0, origY: 0 };
  let hoverCell = null;
  let spacePressed = false;
  let reconvertTimer = null;

  // --- Initialization ---
  async function init() {
    populateSelects();
    initMotifStudio();
    init3DStudio();
    bindEvents();
    await checkHealth();
    loadSample('snowflake');
  }

  function populateSelects() {
    const gSel = $('gaugePreset');
    E.GAUGE_PRESETS.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      gSel.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = 'Своя плотность';
    gSel.appendChild(customOpt);

    const pSel = $('palettePreset');
    E.PALETTE_PRESETS.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      pSel.appendChild(opt);
    });
  }

  async function checkHealth() {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) return;
      const data = await res.json();
      state.desktopMode = Boolean(data.desktopMode);
      if (state.desktopMode) {
        $('btnQuitApp').hidden = false;
      }
    } catch (_) {
      // Static mode fallback
    }
  }

  // --- Image Loading ---
  function loadSample(sampleId) {
    const s = E.generateSampleRGBA(sampleId);
    const names = {
      snowflake: 'Скандинавская снежинка',
      cat: 'Котик в шарфе',
      fox: 'Лисичка',
      heart: 'Сердце жаккард'
    };
    state.projectId = '';
    state.projectTitle = names[sampleId] || 'Узор';
    $('projectNameDisplay').textContent = state.projectTitle;
    state.origRgba = s.rgba;
    state.origWidth = s.width;
    state.origHeight = s.height;
    state.isCropped = false;
    $('btnCropReset').hidden = true;
    setSourceImage(s.rgba, s.width, s.height);
    if (sampleId === 'snowflake') {
      $('rngColors').value = 3;
      state.colorCount = 3;
      $('lblColorsVal').textContent = '3';
    } else if (sampleId === 'heart') {
      $('rngColors').value = 2;
      state.colorCount = 2;
      $('lblColorsVal').textContent = '2';
    } else {
      $('rngColors').value = 5;
      state.colorCount = 5;
      $('lblColorsVal').textContent = '5';
    }
    reconvertFromSource(true);
  }

  function loadImageFile(file) {
    if (!file) return;
    const isImgMime = file.type && file.type.startsWith('image/');
    const isImgExt = /\.(png|jpe?g|webp|gif|bmp|jfif|avif|svg|ico)$/i.test(file.name || '');
    if (!isImgMime && !isImgExt && file.type !== '') {
      $('statusInfo').textContent = `Неподдерживаемый тип файла: ${file.type || file.name}`;
      return;
    }

    $('statusInfo').textContent = `Загрузка: ${file.name}…`;
    const reader = new FileReader();
    reader.onerror = () => {
      $('statusInfo').textContent = 'Ошибка чтения файла изображения';
    };
    reader.onload = ev => {
      const img = new Image();
      img.onerror = () => {
        $('statusInfo').textContent = 'Не удалось декодировать картинку — попробуйте JPG или PNG';
      };
      img.onload = () => {
        const maxDim = 900;
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (!w || !h) {
          $('statusInfo').textContent = 'Пустое изображение';
          return;
        }
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        octx.fillStyle = '#FFFFFF';
        octx.fillRect(0, 0, w, h);
        octx.drawImage(img, 0, 0, w, h);
        const imgData = octx.getImageData(0, 0, w, h);

        state.projectId = '';
        state.projectTitle = (file.name || 'Моя схема').replace(/\.[^.]+$/, '') || 'Моя схема';
        $('projectNameDisplay').textContent = state.projectTitle;
        state.origRgba = imgData.data;
        state.origWidth = w;
        state.origHeight = h;
        state.hasUserUploadedPhoto = true;
        state.contourRgba = null;
        state.contourPoly = [];

        let useRgba = imgData.data;
        let useW = w;
        let useH = h;
        state.isCropped = false;
        $('btnCropReset').hidden = true;

        // Авто-удаление тёмных/белых полос интерфейса, если загружен скриншот телефона
        if (A) {
          const bounds = A.detectScreenshotBounds(imgData.data, w, h);
          if (bounds.isScreenshot && bounds.height < h - 10) {
            const cropped = octx.getImageData(bounds.x, bounds.y, bounds.width, bounds.height);
            useRgba = cropped.data;
            useW = bounds.width;
            useH = bounds.height;
            state.isCropped = true;
            $('btnCropReset').hidden = false;
          }
        }

        setSourceImage(useRgba, useW, useH);
        reconvertFromSource(true);
        if (state.appMode === 'model3d') {
          render3DWorkspace();
        } else if (state.appMode === 'motif') {
          state.motif.presetId = 'auto_photo';
          $('motifPresetSelect').value = 'auto_photo';
          renderMotifWorkspace();
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function setSourceImage(rgba, w, h) {
    state.srcRgba = rgba;
    state.srcWidth = w;
    state.srcHeight = h;

    if (A) {
      state.photoAnalysis = A.analyzePhotoStructure(rgba, w, h);
      if (state.photoAnalysis) {
        state.model3d.baseHex = state.photoAnalysis.primaryHex;
        if ($('inp3dBaseColor')) $('inp3dBaseColor').value = state.model3d.baseHex;
        if (state.motif.presetId === 'auto_photo') {
          state.motif.petalHex = state.photoAnalysis.primaryHex;
          state.motif.centerHex = state.photoAnalysis.secondaryHex;
          if ($('inpPetalColor')) $('inpPetalColor').value = state.motif.petalHex;
          if ($('inpCenterColor')) $('inpCenterColor').value = state.motif.centerHex;
        }
      }
    }

    // Draw reference preview
    const scale = Math.min(112 / w, 112 / h);
    const rw = Math.max(1, Math.round(w * scale));
    const rh = Math.max(1, Math.round(h * scale));
    refCanvas.width = rw;
    refCanvas.height = rh;
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    refCtx.clearRect(0, 0, rw, rh);
    refCtx.drawImage(tmp, 0, 0, rw, rh);
  }

  function reconvertFromSource(fitAfter = false) {
    if (!state.srcRgba) return;
    const preset = E.PALETTE_PRESETS.find(p => p.id === state.palettePresetId);
    const fixedPalette = preset && preset.colors.length >= 2 ? preset.colors : [];

    const chart = E.imageToKnittingChart(state.srcRgba, state.srcWidth, state.srcHeight, {
      targetWidth: state.width,
      targetHeight: state.height,
      lockAspect: state.lockAspect,
      stitchesPer10: state.stitchesPer10,
      rowsPer10: state.rowsPer10,
      colorCount: state.colorCount,
      fixedPalette,
      ditherMode: state.ditherMode,
      despeckle: state.despeckle,
      brightness: state.brightness,
      contrast: state.contrast,
      saturation: state.saturation,
      flipH: state.flipH,
      invert: state.invert
    });

    state.width = chart.width;
    state.height = chart.height;
    state.palette = chart.palette;
    state.grid = chart.grid;
    state.reliefData = A ? A.buildReliefSymbolGrid(state.srcRgba, state.srcWidth, state.srcHeight, state.width, state.height) : null;
    state.activeColorIdx = Math.min(state.activeColorIdx, Math.max(0, state.palette.length - 1));
    state.currentRow = Math.min(state.currentRow, state.height);
    state.history = [];
    state.redoStack = [];
    state.hasManualEdits = false;

    $('inpWidth').value = state.width;
    $('rngWidth').value = Math.min(200, state.width);
    $('inpHeight').value = state.height;

    if (fitAfter) fitToScreen();
    updateAllUI();
  }

  function scheduleReconvert() {
    clearTimeout(reconvertTimer);
    reconvertTimer = setTimeout(() => {
      if (!state.hasManualEdits) {
        reconvertFromSource(false);
      } else {
        updateSizeBadge();
        renderCanvas();
      }
    }, 60);
  }

  // --- History ---
  function pushUndo() {
    state.history.push({
      grid: new Int32Array(state.grid),
      palette: state.palette.map(c => ({ ...c, rgb: [...c.rgb], lab: [...c.lab] }))
    });
    if (state.history.length > 40) state.history.shift();
    state.redoStack = [];
    state.hasManualEdits = true;
    updateUndoButtons();
  }

  function undo() {
    if (state.history.length === 0) return;
    state.redoStack.push({
      grid: new Int32Array(state.grid),
      palette: state.palette.map(c => ({ ...c, rgb: [...c.rgb], lab: [...c.lab] }))
    });
    const prev = state.history.pop();
    state.grid = prev.grid;
    state.palette = prev.palette;
    updateAllUI();
  }

  function redo() {
    if (state.redoStack.length === 0) return;
    state.history.push({
      grid: new Int32Array(state.grid),
      palette: state.palette.map(c => ({ ...c, rgb: [...c.rgb], lab: [...c.lab] }))
    });
    const next = state.redoStack.pop();
    state.grid = next.grid;
    state.palette = next.palette;
    updateAllUI();
  }

  function updateUndoButtons() {
    $('btnUndo').disabled = state.history.length === 0;
    $('btnRedo').disabled = state.redoStack.length === 0;
  }

  // --- Geometry & Rendering ---
  function getCellDimensions() {
    const aspect = Math.max(0.35, Math.min(2.5, state.stitchesPer10 / Math.max(1, state.rowsPer10)));
    const cellW = state.baseCellW * state.zoom;
    const cellH = cellW * aspect;
    return { cellW, cellH };
  }

  function fitToScreen() {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height || !state.width || !state.height) return;
    const aspect = Math.max(0.35, Math.min(2.5, state.stitchesPer10 / Math.max(1, state.rowsPer10)));
    const pad = 84;
    const availW = Math.max(120, rect.width - pad);
    const availH = Math.max(120, rect.height - pad - 36);
    const cellW = Math.min(availW / state.width, availH / (state.height * aspect));
    state.zoom = Math.max(0.15, Math.min(6, cellW / state.baseCellW));
    const finalW = state.width * state.baseCellW * state.zoom;
    const finalH = state.height * state.baseCellW * state.zoom * aspect;
    state.panX = Math.round((rect.width - finalW) / 2);
    state.panY = Math.round((rect.height - 28 - finalH) / 2);
    $('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
    renderCanvas();
  }

  function renderCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = stage.getBoundingClientRect();
    const cw = Math.max(1, Math.floor(rect.width));
    const ch = Math.max(1, Math.floor(rect.height));

    if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
      canvas.width = Math.floor(cw * dpr);
      canvas.height = Math.floor(ch * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    if (!state.width || !state.height || state.palette.length === 0) return;

    const { cellW, cellH } = getCellDimensions();
    const totalW = state.width * cellW;
    const totalH = state.height * cellH;
    const ox = state.panX;
    const oy = state.panY;

    // Paper shadow under chart
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(ox + 4, oy + 4, totalW, totalH);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(ox, oy, totalW, totalH);

    // Visible bounds culling
    const minX = Math.max(0, Math.floor(-ox / cellW));
    const maxX = Math.min(state.width - 1, Math.ceil((cw - ox) / cellW));
    const minY = Math.max(0, Math.floor(-oy / cellH));
    const maxY = Math.min(state.height - 1, Math.ceil((ch - oy) / cellH));

    const activeRowY = state.bottomUp
      ? (state.height - state.currentRow)
      : (state.currentRow - 1);

    const drawSymbols = (state.viewMode === 'color-symbol' || state.viewMode === 'bw-symbol' || state.viewMode === 'relief') && cellW >= 10 && cellH >= 10;
    if (drawSymbols) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const fontSize = Math.max(8, Math.floor(Math.min(cellW, cellH) * 0.62));
      ctx.font = `600 ${fontSize}px "Segoe UI Symbol", "Segoe UI", sans-serif`;
    }

    for (let y = minY; y <= maxY; y++) {
      const py = oy + y * cellH;
      const isRowDimmed = state.trackerActive && (state.bottomUp ? y > activeRowY : y < activeRowY);

      for (let x = minX; x <= maxX; x++) {
        const px = ox + x * cellW;
        const cIdx = state.grid[y * state.width + x];
        const pal = state.palette[cIdx] || { hex: '#FFFFFF', rgb: [255, 255, 255] };

        if (state.viewMode === 'relief' && state.reliefData) {
          const rIdx = state.reliefData.grid[y * state.width + x] || 0;
          const rPal = state.reliefData.palette[rIdx] || { hex: '#F4F1EA', rgb: [244, 241, 234] };
          ctx.fillStyle = rPal.hex;
          ctx.fillRect(px, py, cellW + 0.4, cellH + 0.4);
          if (drawSymbols) {
            ctx.fillStyle = rIdx === 2 ? '#FFFFFF' : '#181818';
            ctx.fillText(state.reliefData.symbols[rIdx] || '|', px + cellW / 2, py + cellH / 2 + 0.5);
          }
        } else if (state.viewMode === 'bw-symbol') {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(px, py, cellW + 0.4, cellH + 0.4);
          if (drawSymbols) {
            ctx.fillStyle = '#181818';
            const sym = E.KNITTING_SYMBOLS[cIdx % E.KNITTING_SYMBOLS.length];
            ctx.fillText(sym, px + cellW / 2, py + cellH / 2 + 0.5);
          }
        } else if (state.viewMode === 'knit-v') {
          drawKnitVStitch(ctx, px, py, cellW, cellH, pal.hex);
        } else {
          ctx.fillStyle = pal.hex;
          ctx.fillRect(px, py, cellW + 0.4, cellH + 0.4);
          if (drawSymbols) {
            ctx.fillStyle = E.contrastTextColor(pal.rgb);
            const sym = E.KNITTING_SYMBOLS[cIdx % E.KNITTING_SYMBOLS.length];
            ctx.fillText(sym, px + cellW / 2, py + cellH / 2 + 0.5);
          }
        }

        if (isRowDimmed) {
          ctx.fillStyle = 'rgba(244, 239, 232, 0.62)';
          ctx.fillRect(px, py, cellW + 0.4, cellH + 0.4);
        }
      }
    }

    // Grid lines
    if (state.showGrid && cellW >= 4) {
      for (let x = minX; x <= maxX + 1; x++) {
        const px = Math.round(ox + x * cellW) + 0.5;
        const stitchNum = state.width - x;
        const isTen = x % 10 === 0 || stitchNum % 10 === 0;
        const isFive = x % 5 === 0 || stitchNum % 5 === 0;
        ctx.strokeStyle = isTen ? 'rgba(20, 25, 35, 0.55)' : isFive ? 'rgba(20, 25, 35, 0.28)' : 'rgba(20, 25, 35, 0.12)';
        ctx.lineWidth = isTen ? 1.3 : 1;
        ctx.beginPath();
        ctx.moveTo(px, oy + minY * cellH);
        ctx.lineTo(px, oy + (maxY + 1) * cellH);
        ctx.stroke();
      }
      for (let y = minY; y <= maxY + 1; y++) {
        const py = Math.round(oy + y * cellH) + 0.5;
        const rowNum = state.bottomUp ? (state.height - y) : y;
        const isTen = rowNum % 10 === 0;
        const isFive = rowNum % 5 === 0;
        ctx.strokeStyle = isTen ? 'rgba(20, 25, 35, 0.55)' : isFive ? 'rgba(20, 25, 35, 0.28)' : 'rgba(20, 25, 35, 0.12)';
        ctx.lineWidth = isTen ? 1.3 : 1;
        ctx.beginPath();
        ctx.moveTo(ox + minX * cellW, py);
        ctx.lineTo(ox + (maxX + 1) * cellW, py);
        ctx.stroke();
      }
    }

    // Outer frame
    ctx.strokeStyle = '#1f242b';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox, oy, totalW, totalH);

    // Active row highlight in Tracker mode
    if (state.trackerActive && activeRowY >= 0 && activeRowY < state.height) {
      const ry = oy + activeRowY * cellH;
      ctx.strokeStyle = '#c84b31';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(ox - 1, ry, totalW + 2, cellH);

      const isRTL = !state.flatMode || (state.currentRow % 2 === 1);
      ctx.fillStyle = '#c84b31';
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isRTL ? '←' : '→', isRTL ? ox + totalW + 14 : ox - 14, ry + cellH / 2);
    }

    // Rulers / Numbers (every 5 stitches / rows, or every 1 if zoomed in)
    drawRulers(ctx, ox, oy, cellW, cellH, totalW, totalH);

    // Hover highlight
    if (hoverCell && hoverCell.x >= 0 && hoverCell.x < state.width && hoverCell.y >= 0 && hoverCell.y < state.height) {
      ctx.strokeStyle = '#2d5a7b';
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + hoverCell.x * cellW, oy + hoverCell.y * cellH, cellW, cellH);
    }
  }

  function drawKnitVStitch(c, px, py, w, h, hex) {
    c.fillStyle = '#2b2b2b';
    c.fillRect(px, py, w + 0.4, h + 0.4);
    c.fillStyle = hex;

    // Two angled yarn loops forming a V-stitch
    const padX = w * 0.08;
    const padY = h * 0.06;
    const midX = px + w / 2;

    c.beginPath();
    c.moveTo(px + padX, py + padY);
    c.quadraticCurveTo(midX - w * 0.04, py + h * 0.55, midX - padX * 0.5, py + h - padY);
    c.lineTo(px + padX * 0.5, py + h * 0.65);
    c.closePath();
    c.fill();

    c.beginPath();
    c.moveTo(px + w - padX, py + padY);
    c.quadraticCurveTo(midX + w * 0.04, py + h * 0.55, midX + padX * 0.5, py + h - padY);
    c.lineTo(px + w - padX * 0.5, py + h * 0.65);
    c.closePath();
    c.fill();

    // Subtle center fill for clarity
    c.fillRect(px + w * 0.16, py + h * 0.14, w * 0.68, h * 0.58);
  }

  function drawRulers(c, ox, oy, cellW, cellH, totalW, totalH) {
    const stepX = cellW >= 18 ? 1 : cellW >= 8 ? 5 : 10;
    const stepY = cellH >= 18 ? 1 : cellH >= 8 ? 5 : 10;

    c.fillStyle = '#333a44';
    c.font = '600 10px Consolas, monospace';

    // Bottom & Top stitch numbers (knitter reads 1..W from right to left on odd rows)
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (let x = 0; x < state.width; x++) {
      const num = state.width - x; // standard knitting chart: 1 on right
      if (num === 1 || num === state.width || num % stepX === 0) {
        const cx = ox + x * cellW + cellW / 2;
        c.fillText(String(num), cx, oy + totalH + 5);
      }
    }

    // Row numbers on Right & Left
    c.textBaseline = 'middle';
    for (let y = 0; y < state.height; y++) {
      const rowNum = state.bottomUp ? (state.height - y) : (y + 1);
      if (rowNum === 1 || rowNum === state.height || rowNum % stepY === 0) {
        const cy = oy + y * cellH + cellH / 2;
        c.textAlign = 'left';
        c.fillText(String(rowNum), ox + totalW + 6, cy);
        c.textAlign = 'right';
        c.fillText(String(rowNum), ox - 6, cy);
      }
    }
  }

  // --- UI Updates ---
  function updateAllUI() {
    updateSizeBadge();
    updatePalettePanel();
    updateTrackerPanel();
    updateUndoButtons();
    renderCanvas();
  }

  function updateSizeBadge() {
    const total = state.width * state.height;
    const wCm = ((state.width * 10) / Math.max(1, state.stitchesPer10)).toFixed(1);
    const hCm = ((state.height * 10) / Math.max(1, state.rowsPer10)).toFixed(1);
    $('sizeBadge').innerHTML = `Готовое полотно: <strong>${wCm} × ${hCm} см</strong> (${total} п.)`;
  }

  function updatePalettePanel() {
    const stats = E.analyzeChart(state.grid, state.width, state.height, state.palette, state.stitchesPer10, state.rowsPer10);
    const warn = $('floatWarning');
    if (stats.longestFloatGap > 5) {
      warn.hidden = false;
      warn.textContent = `⚠️ В схеме есть протяжки до ${stats.longestFloatGap} петель. В жаккарде перекручивайте нити каждые 3–5 петель или используйте технику интарсии.`;
    } else {
      warn.hidden = true;
    }

    const list = $('paletteList');
    list.innerHTML = '';

    stats.colors.forEach((cStat, idx) => {
      const row = document.createElement('div');
      row.className = 'pal-item' + (idx === state.activeColorIdx ? ' selected' : '');

      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.className = 'pal-color-input';
      colorInput.value = cStat.hex;
      colorInput.title = 'Изменить оттенок пряжи';
      colorInput.addEventListener('click', ev => ev.stopPropagation());
      colorInput.addEventListener('change', ev => {
        pushUndo();
        const hex = ev.target.value.toUpperCase();
        const rgb = E.hexToRgb(hex);
        state.palette[idx] = { hex, rgb, lab: E.rgbToLab(rgb[0], rgb[1], rgb[2]) };
        updateAllUI();
      });

      const sym = document.createElement('div');
      sym.className = 'pal-sym';
      sym.textContent = cStat.symbol;

      const meta = document.createElement('div');
      meta.className = 'pal-meta';
      meta.innerHTML = `<span class="pal-hex">${cStat.hex}</span><span class="pal-stats">${cStat.count} п. (${cStat.percent}%)</span>`;

      const mergeBtn = document.createElement('button');
      mergeBtn.className = 'pal-merge-btn';
      mergeBtn.textContent = 'Слить';
      mergeBtn.title = 'Объединить этот цвет с ближайшим похожим цветом';
      mergeBtn.disabled = state.palette.length <= 2;
      mergeBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        if (state.palette.length <= 2) return;
        pushUndo();
        // Find closest other color in CIE Lab
        let bestTarget = idx === 0 ? 1 : 0;
        let bestDist = Infinity;
        for (let j = 0; j < state.palette.length; j++) {
          if (j === idx) continue;
          const d = E.labDistanceSq(state.palette[idx].lab, state.palette[j].lab);
          if (d < bestDist) {
            bestDist = d;
            bestTarget = j;
          }
        }
        const merged = E.mergePaletteColors(state.grid, state.palette, idx, bestTarget);
        state.grid = merged.grid;
        state.palette = merged.palette;
        state.activeColorIdx = Math.min(state.activeColorIdx, state.palette.length - 1);
        updateAllUI();
      });

      row.addEventListener('click', () => {
        state.activeColorIdx = idx;
        updatePalettePanel();
      });

      row.append(colorInput, sym, meta, mergeBtn);
      list.appendChild(row);
    });
  }

  function updateTrackerPanel() {
    const rows = E.generateRowInstructions(state.grid, state.width, state.height, state.palette, {
      bottomUp: state.bottomUp,
      flatAlternating: state.flatMode
    });
    $('lblTotalRows').textContent = String(rows.length);
    if (state.currentRow < 1) state.currentRow = 1;
    if (state.currentRow > rows.length) state.currentRow = rows.length;
    $('lblCurRow').textContent = String(state.currentRow);

    const cur = rows[state.currentRow - 1];
    const bd = $('curRowBreakdown');
    bd.innerHTML = '';
    if (cur) {
      $('lblRowDirection').textContent = `Направление: ${cur.directionLabel}`;
      cur.runs.forEach(run => {
        const chip = document.createElement('span');
        chip.className = 'run-chip';
        chip.innerHTML = `<span class="run-dot" style="background:${run.hex}"></span>${run.count}×[${run.symbol}]`;
        bd.appendChild(chip);
      });
    }

    const rList = $('rowList');
    rList.innerHTML = '';
    // Render reversed if bottomUp so row 1 is at bottom or keep chronological with auto-scroll
    rows.forEach(r => {
      const item = document.createElement('div');
      item.className = 'row-item' +
        (r.rowNumber === state.currentRow ? ' current' : r.rowNumber < state.currentRow ? ' done' : '');
      item.innerHTML = `<span class="row-item-num">Ряд ${r.rowNumber}</span><span>${r.text}</span>`;
      item.addEventListener('click', () => {
        state.currentRow = r.rowNumber;
        if (!$('chkTrackerActive').checked) {
          $('chkTrackerActive').checked = true;
          state.trackerActive = true;
        }
        updateTrackerPanel();
        renderCanvas();
      });
      rList.appendChild(item);
    });
  }

  // --- Pointer / Canvas Tools ---
  function screenToCell(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { cellW, cellH } = getCellDimensions();
    const gx = Math.floor((x - state.panX) / cellW);
    const gy = Math.floor((y - state.panY) / cellH);
    return { x: gx, y: gy };
  }

  function applyToolAt(cx, cy, isDrag = false) {
    if (cx < 0 || cx >= state.width || cy < 0 || cy >= state.height) return;
    const idx = cy * state.width + cx;

    if (state.tool === 'picker') {
      state.activeColorIdx = state.grid[idx];
      state.tool = 'brush';
      updateToolButtons();
      updatePalettePanel();
      return;
    }

    if (state.tool === 'fill' && !isDrag) {
      if (state.grid[idx] === state.activeColorIdx) return;
      pushUndo();
      state.grid = E.floodFill(state.grid, state.width, state.height, cx, cy, state.activeColorIdx);
      updateAllUI();
      return;
    }

    if (state.tool === 'brush') {
      if (state.grid[idx] === state.activeColorIdx) return;
      if (!isDrag) pushUndo();
      state.grid[idx] = state.activeColorIdx;
      renderCanvas();
    }
  }

  function updateToolButtons() {
    document.querySelectorAll('.btn-tool').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === state.tool);
    });
    canvas.style.cursor = state.tool === 'pan' || spacePressed ? 'grab' : 'crosshair';
  }

  // --- Exports ---
  function buildExportCanvas() {
    const cellW = 24;
    const aspect = Math.max(0.4, Math.min(2.2, state.stitchesPer10 / Math.max(1, state.rowsPer10)));
    const cellH = Math.round(cellW * aspect);
    const marginL = 56, marginR = 56, marginT = 76, marginB = 56;
    const chartW = state.width * cellW;
    const chartH = state.height * cellH;
    const legendRows = Math.ceil(state.palette.length / 3);
    const legendH = 44 + legendRows * 30;

    const out = document.createElement('canvas');
    out.width = Math.max(680, marginL + chartW + marginR);
    out.height = marginT + chartH + marginB + legendH;
    const c = out.getContext('2d');

    c.fillStyle = '#FFFFFF';
    c.fillRect(0, 0, out.width, out.height);

    // Header
    const stats = E.analyzeChart(state.grid, state.width, state.height, state.palette, state.stitchesPer10, state.rowsPer10);
    c.fillStyle = '#1f242b';
    c.font = 'bold 20px "Segoe UI", sans-serif';
    c.fillText(state.projectTitle, marginL, 32);
    c.font = '13px "Segoe UI", sans-serif';
    c.fillStyle = '#555d66';
    c.fillText(
      `Размер: ${state.width} п. × ${state.height} р. (≈ ${stats.widthCm} × ${stats.heightCm} см при плотности ${state.stitchesPer10}п × ${state.rowsPer10}р / 10 см)`,
      marginL,
      54
    );

    const ox = marginL;
    const oy = marginT;
    const bwOnly = state.viewMode === 'bw-symbol';

    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const fontSym = `600 ${Math.max(9, Math.floor(Math.min(cellW, cellH) * 0.62))}px "Segoe UI Symbol", sans-serif`;

    for (let y = 0; y < state.height; y++) {
      for (let x = 0; x < state.width; x++) {
        const cIdx = state.grid[y * state.width + x];
        const pal = state.palette[cIdx] || { hex: '#FFFFFF', rgb: [255, 255, 255] };
        const px = ox + x * cellW;
        const py = oy + y * cellH;

        c.fillStyle = bwOnly ? '#FFFFFF' : pal.hex;
        c.fillRect(px, py, cellW, cellH);

        if (state.viewMode !== 'color') {
          c.font = fontSym;
          c.fillStyle = bwOnly ? '#111111' : E.contrastTextColor(pal.rgb);
          c.fillText(E.KNITTING_SYMBOLS[cIdx % E.KNITTING_SYMBOLS.length], px + cellW / 2, py + cellH / 2);
        }
      }
    }

    // Grid
    for (let x = 0; x <= state.width; x++) {
      const sNum = state.width - x;
      const bold = x % 10 === 0 || sNum % 10 === 0;
      const mid = x % 5 === 0 || sNum % 5 === 0;
      c.strokeStyle = bold ? '#111111' : mid ? '#666666' : '#cccccc';
      c.lineWidth = bold ? 1.6 : 0.8;
      c.beginPath();
      c.moveTo(ox + x * cellW, oy);
      c.lineTo(ox + x * cellW, oy + chartH);
      c.stroke();
    }
    for (let y = 0; y <= state.height; y++) {
      const rNum = state.bottomUp ? (state.height - y) : y;
      const bold = rNum % 10 === 0;
      const mid = rNum % 5 === 0;
      c.strokeStyle = bold ? '#111111' : mid ? '#666666' : '#cccccc';
      c.lineWidth = bold ? 1.6 : 0.8;
      c.beginPath();
      c.moveTo(ox, oy + y * cellH);
      c.lineTo(ox + chartW, oy + y * cellH);
      c.stroke();
    }

    // Numbers
    c.fillStyle = '#222222';
    c.font = 'bold 11px Consolas, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (let x = 0; x < state.width; x++) {
      const num = state.width - x;
      if (num === 1 || num === state.width || num % 5 === 0) {
        c.fillText(String(num), ox + x * cellW + cellW / 2, oy + chartH + 8);
      }
    }
    c.textBaseline = 'middle';
    for (let y = 0; y < state.height; y++) {
      const rNum = state.bottomUp ? (state.height - y) : (y + 1);
      if (rNum === 1 || rNum === state.height || rNum % 5 === 0) {
        const cy = oy + y * cellH + cellH / 2;
        c.textAlign = 'left';
        c.fillText(String(rNum), ox + chartW + 8, cy);
        c.textAlign = 'right';
        c.fillText(String(rNum), ox - 8, cy);
      }
    }

    // Legend
    const legTop = oy + chartH + marginB;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    c.font = 'bold 14px "Segoe UI", sans-serif';
    c.fillStyle = '#1f242b';
    c.fillText('Условные обозначения и расход петель:', marginL, legTop + 12);

    const colW = Math.floor((out.width - marginL - marginR) / 3);
    stats.colors.forEach((cs, i) => {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const lx = marginL + col * colW;
      const ly = legTop + 40 + row * 28;
      c.fillStyle = bwOnly ? '#FFFFFF' : cs.hex;
      c.fillRect(lx, ly - 10, 22, 22);
      c.strokeStyle = '#333333';
      c.lineWidth = 1;
      c.strokeRect(lx, ly - 10, 22, 22);

      c.fillStyle = bwOnly ? '#111111' : E.contrastTextColor(state.palette[i].rgb);
      c.font = 'bold 13px sans-serif';
      c.textAlign = 'center';
      c.fillText(cs.symbol, lx + 11, ly + 1);

      c.textAlign = 'left';
      c.fillStyle = '#222222';
      c.font = '12px "Segoe UI", sans-serif';
      c.fillText(`${cs.hex} — ${cs.count} п. (${cs.percent}%)`, lx + 30, ly + 1);
    });

    return out;
  }

  function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 300);
  }

  function exportPNG() {
    const c = buildExportCanvas();
    c.toBlob(blob => {
      if (blob) downloadBlob(blob, `${safeFilename(state.projectTitle)}_схема.png`);
    }, 'image/png');
  }

  function exportSVG() {
    const cellW = 20;
    const cellH = Math.round(cellW * (state.stitchesPer10 / Math.max(1, state.rowsPer10)));
    const w = state.width * cellW;
    const h = state.height * cellH;
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    ];
    for (let y = 0; y < state.height; y++) {
      for (let x = 0; x < state.width; x++) {
        const cIdx = state.grid[y * state.width + x];
        const hex = (state.palette[cIdx] && state.palette[cIdx].hex) || '#FFFFFF';
        parts.push(`<rect x="${x * cellW}" y="${y * cellH}" width="${cellW}" height="${cellH}" fill="${hex}" stroke="#ccc" stroke-width="0.5"/>`);
      }
    }
    parts.push('</svg>');
    downloadBlob(new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' }), `${safeFilename(state.projectTitle)}.svg`);
  }

  function exportTXT() {
    const stats = E.analyzeChart(state.grid, state.width, state.height, state.palette, state.stitchesPer10, state.rowsPer10);
    const rows = E.generateRowInstructions(state.grid, state.width, state.height, state.palette, {
      bottomUp: state.bottomUp,
      flatAlternating: state.flatMode
    });
    const lines = [
      `СХЕМА ВЯЗАНИЯ: ${state.projectTitle}`,
      `Размер: ${state.width} петель × ${state.height} рядов (≈ ${stats.widthCm} × ${stats.heightCm} см)`,
      `Плотность: ${state.stitchesPer10} петель × ${state.rowsPer10} рядов на 10×10 см`,
      '',
      'ПАЛИТРА:'
    ];
    stats.colors.forEach(c => {
      lines.push(`  [${c.symbol}] ${c.hex} — ${c.count} петель (${c.percent}%)`);
    });
    lines.push('', 'ПОРЯДОВАЯ ИНСТРУКЦИЯ:');
    rows.forEach(r => {
      lines.push(`Ряд ${r.rowNumber} (${r.directionLabel}): ${r.text}`);
    });
    downloadBlob(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }), `${safeFilename(state.projectTitle)}_ряды.txt`);
  }

  function exportPrint() {
    const c = buildExportCanvas();
    const area = $('printArea');
    area.innerHTML = `<img src="${c.toDataURL('image/png')}" alt="Схема вязания" />`;
    setTimeout(() => window.print(), 120);
  }

  function serializeProject() {
    return {
      id: state.projectId || undefined,
      title: state.projectTitle,
      width: state.width,
      height: state.height,
      colorCount: state.palette.length,
      preview: buildExportCanvas().toDataURL('image/png'),
      data: {
        stitchesPer10: state.stitchesPer10,
        rowsPer10: state.rowsPer10,
        bottomUp: state.bottomUp,
        flatMode: state.flatMode,
        currentRow: state.currentRow,
        palette: state.palette.map(p => p.hex),
        grid: Array.from(state.grid)
      }
    };
  }

  function loadSerializedProject(proj) {
    if (!proj || !proj.data || !Array.isArray(proj.data.grid)) return;
    state.projectId = proj.id || '';
    state.projectTitle = proj.title || 'Загруженная схема';
    $('projectNameDisplay').textContent = state.projectTitle;
    state.width = proj.width;
    state.height = proj.height;
    state.stitchesPer10 = proj.data.stitchesPer10 || 22;
    state.rowsPer10 = proj.data.rowsPer10 || 30;
    state.bottomUp = proj.data.bottomUp !== false;
    state.flatMode = proj.data.flatMode !== false;
    state.currentRow = proj.data.currentRow || 1;
    state.palette = (proj.data.palette || []).map(hex => {
      const rgb = E.hexToRgb(hex);
      return { hex, rgb, lab: E.rgbToLab(rgb[0], rgb[1], rgb[2]) };
    });
    state.grid = new Int32Array(proj.data.grid);
    state.history = [];
    state.redoStack = [];
    state.hasManualEdits = true;

    $('inpWidth').value = state.width;
    $('inpHeight').value = state.height;
    $('inpGaugeS').value = state.stitchesPer10;
    $('inpGaugeR').value = state.rowsPer10;
    $('chkBottomUp').checked = state.bottomUp;
    $('chkFlatMode').checked = state.flatMode;
    fitToScreen();
    updateAllUI();
  }

  async function saveToLibrary() {
    const title = prompt('Название схемы для сохранения:', state.projectTitle);
    if (title === null) return;
    state.projectTitle = title.trim() || 'Схема без названия';
    $('projectNameDisplay').textContent = state.projectTitle;
    const payload = serializeProject();

    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const saved = await res.json();
      state.projectId = saved.id;
      $('statusInfo').textContent = `Сохранено: «${saved.title}»`;
    } catch (err) {
      alert('Локальный сервер недоступен для сохранения библиотеки, скачайте файл через Экспорт → .knitproj.json');
    }
  }

  async function openProjectsModal() {
    $('projectsModal').hidden = false;
    const body = $('projectsListBody');
    body.innerHTML = 'Загрузка…';
    try {
      const res = await fetch('/api/projects');
      const data = await res.json();
      const projects = data.projects || [];
      if (projects.length === 0) {
        body.innerHTML = '<p>Пока нет сохранённых схем. Нажмите «💾 Сохранить», чтобы добавить текущую схему.</p>';
        return;
      }
      body.innerHTML = '';
      projects.forEach(p => {
        const card = document.createElement('div');
        card.className = 'proj-card';
        const dt = p.updatedAt ? new Date(p.updatedAt).toLocaleString('ru-RU') : '';
        card.innerHTML = `
          <div class="proj-info">
            ${p.preview ? `<img class="proj-thumb" src="${p.preview}" alt=""/>` : ''}
            <div>
              <strong>${escapeHtml(p.title)}</strong><br/>
              <small>${p.width}×${p.height} п. · ${p.colorCount} цв. · ${dt}</small>
            </div>
          </div>
          <div class="proj-actions">
            <button class="btn btn-primary btn-open">Открыть</button>
            <button class="btn btn-danger-ghost btn-del">Удалить</button>
          </div>
        `;
        card.querySelector('.btn-open').addEventListener('click', async () => {
          const r = await fetch(`/api/projects/${encodeURIComponent(p.id)}`);
          if (r.ok) {
            const full = await r.json();
            loadSerializedProject(full);
            $('projectsModal').hidden = true;
          }
        });
        card.querySelector('.btn-del').addEventListener('click', async () => {
          if (!confirm(`Удалить схему «${p.title}»?`)) return;
          await fetch(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          openProjectsModal();
        });
        body.appendChild(card);
      });
    } catch (_) {
      body.innerHTML = '<p>Не удалось загрузить список проектов.</p>';
    }
  }

  function safeFilename(s) {
    return String(s || 'knitting_chart').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'knitting_chart';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // --- Event Bindings ---
  function bindEvents() {
    $('fileInput').addEventListener('change', ev => {
      if (ev.target.files[0]) loadImageFile(ev.target.files[0]);
      ev.target.value = '';
    });

    $('sampleSelect').addEventListener('change', ev => {
      if (ev.target.value) loadSample(ev.target.value);
      ev.target.value = '';
    });

    // Drag & Drop anywhere on window
    document.body.addEventListener('dragover', ev => {
      ev.preventDefault();
      if ($('dropOverlay')) $('dropOverlay').classList.add('visible');
    });
    document.body.addEventListener('dragleave', ev => {
      if (ev.target === document.body || ev.relatedTarget === null) {
        if ($('dropOverlay')) $('dropOverlay').classList.remove('visible');
      }
    });
    document.body.addEventListener('drop', ev => {
      ev.preventDefault();
      if ($('dropOverlay')) $('dropOverlay').classList.remove('visible');
      if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]) {
        loadImageFile(ev.dataTransfer.files[0]);
      }
    });

    // Tools
    document.querySelectorAll('.btn-tool').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tool = btn.dataset.tool;
        updateToolButtons();
      });
    });

    $('btnUndo').addEventListener('click', undo);
    $('btnRedo').addEventListener('click', redo);
    $('btnMirrorH').addEventListener('click', () => {
      pushUndo();
      state.grid = E.mirrorGridH(state.grid, state.width, state.height);
      updateAllUI();
    });

    $('viewModeSelect').addEventListener('change', ev => {
      state.viewMode = ev.target.value;
      renderCanvas();
    });

    // Zoom
    $('btnZoomIn').addEventListener('click', () => setZoom(state.zoom * 1.25));
    $('btnZoomOut').addEventListener('click', () => setZoom(state.zoom / 1.25));
    $('btnZoomFit').addEventListener('click', fitToScreen);

    // Left panel settings
    $('gaugePreset').addEventListener('change', ev => {
      const p = E.GAUGE_PRESETS.find(g => g.id === ev.target.value);
      if (p) {
        state.stitchesPer10 = p.stitchesPer10;
        state.rowsPer10 = p.rowsPer10;
        $('inpGaugeS').value = p.stitchesPer10;
        $('inpGaugeR').value = p.rowsPer10;
        scheduleReconvert();
      }
    });

    const syncWidth = val => {
      state.width = Math.max(6, Math.min(250, Number(val) || 60));
      $('inpWidth').value = state.width;
      $('rngWidth').value = Math.min(200, state.width);
      scheduleReconvert();
    };
    $('inpWidth').addEventListener('change', ev => syncWidth(ev.target.value));
    $('rngWidth').addEventListener('input', ev => syncWidth(ev.target.value));
    $('inpHeight').addEventListener('change', ev => {
      state.height = Math.max(6, Math.min(250, Number(ev.target.value) || 60));
      state.lockAspect = false;
      $('chkLockAspect').checked = false;
      scheduleReconvert();
    });
    $('chkLockAspect').addEventListener('change', ev => {
      state.lockAspect = ev.target.checked;
      scheduleReconvert();
    });
    $('inpGaugeS').addEventListener('change', ev => {
      state.stitchesPer10 = Math.max(5, Number(ev.target.value) || 22);
      $('gaugePreset').value = 'custom';
      scheduleReconvert();
    });
    $('inpGaugeR').addEventListener('change', ev => {
      state.rowsPer10 = Math.max(5, Number(ev.target.value) || 30);
      $('gaugePreset').value = 'custom';
      scheduleReconvert();
    });

    $('rngColors').addEventListener('input', ev => {
      state.colorCount = Number(ev.target.value);
      $('lblColorsVal').textContent = String(state.colorCount);
      $('palettePreset').value = 'auto';
      state.palettePresetId = 'auto';
      scheduleReconvert();
    });
    $('palettePreset').addEventListener('change', ev => {
      state.palettePresetId = ev.target.value;
      const preset = E.PALETTE_PRESETS.find(p => p.id === state.palettePresetId);
      if (preset && preset.colors.length >= 2) {
        state.colorCount = preset.colors.length;
        $('rngColors').value = state.colorCount;
        $('lblColorsVal').textContent = String(state.colorCount);
      }
      scheduleReconvert();
    });
    $('ditherSelect').addEventListener('change', ev => {
      state.ditherMode = ev.target.value;
      scheduleReconvert();
    });
    $('despeckleSelect').addEventListener('change', ev => {
      state.despeckle = Number(ev.target.value);
      scheduleReconvert();
    });

    const bindSlider = (id, lblId, key) => {
      $(id).addEventListener('input', ev => {
        state[key] = Number(ev.target.value);
        $(lblId).textContent = String(state[key]);
        scheduleReconvert();
      });
    };
    bindSlider('rngBright', 'lblBright', 'brightness');
    bindSlider('rngContrast', 'lblContrast', 'contrast');
    bindSlider('rngSat', 'lblSat', 'saturation');

    $('chkFlipH').addEventListener('change', ev => {
      state.flipH = ev.target.checked;
      scheduleReconvert();
    });
    $('chkInvert').addEventListener('change', ev => {
      state.invert = ev.target.checked;
      scheduleReconvert();
    });
    $('btnReconvert').addEventListener('click', () => reconvertFromSource(false));

    $('chkGrid').addEventListener('change', ev => { state.showGrid = ev.target.checked; renderCanvas(); });
    $('chkBottomUp').addEventListener('change', ev => { state.bottomUp = ev.target.checked; updateAllUI(); });
    $('chkFlatMode').addEventListener('change', ev => { state.flatMode = ev.target.checked; updateAllUI(); });
    $('chkShowRef').addEventListener('change', ev => {
      state.showRef = ev.target.checked;
      $('refPreviewBox').style.display = state.showRef ? 'flex' : 'none';
    });

    // Right panel tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        $('tab-' + btn.dataset.tab).classList.add('active');
      });
    });

    // Palette tools
    $('btnAddColor').addEventListener('click', () => {
      if (state.palette.length >= 24) return;
      pushUndo();
      const hex = '#C84B31';
      const rgb = E.hexToRgb(hex);
      state.palette.push({ hex, rgb, lab: E.rgbToLab(rgb[0], rgb[1], rgb[2]) });
      state.activeColorIdx = state.palette.length - 1;
      updateAllUI();
    });

    $('btnResetManual').addEventListener('click', () => {
      // Remove completely unused colors from palette
      const used = new Set();
      for (const c of state.grid) used.add(c);
      if (used.size === state.palette.length || used.size === 0) return;
      pushUndo();
      const remap = new Map();
      const nextPal = [];
      state.palette.forEach((p, idx) => {
        if (used.has(idx)) {
          remap.set(idx, nextPal.length);
          nextPal.push(p);
        }
      });
      const nextGrid = new Int32Array(state.grid.length);
      for (let i = 0; i < state.grid.length; i++) nextGrid[i] = remap.get(state.grid[i]) ?? 0;
      state.palette = nextPal;
      state.grid = nextGrid;
      state.activeColorIdx = Math.min(state.activeColorIdx, state.palette.length - 1);
      updateAllUI();
    });

    document.querySelectorAll('[data-shift]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [dx, dy] = btn.dataset.shift.split(',').map(Number);
        pushUndo();
        state.grid = E.shiftGrid(state.grid, state.width, state.height, dx, dy);
        updateAllUI();
      });
    });

    // Tracker
    $('chkTrackerActive').addEventListener('change', ev => {
      state.trackerActive = ev.target.checked;
      renderCanvas();
    });
    $('btnPrevRow').addEventListener('click', () => stepRow(-1));
    $('btnNextRow').addEventListener('click', () => stepRow(1));

    // Canvas mouse/wheel
    canvas.addEventListener('mousedown', ev => {
      if (ev.button === 1 || ev.button === 2 || state.tool === 'pan' || spacePressed) {
        isPanning = true;
        panStart = { x: ev.clientX, y: ev.clientY, origX: state.panX, origY: state.panY };
        canvas.style.cursor = 'grabbing';
        return;
      }
      if (ev.button === 0) {
        isPointerDown = true;
        const cell = screenToCell(ev.clientX, ev.clientY);
        applyToolAt(cell.x, cell.y, false);
      }
    });

    window.addEventListener('mousemove', ev => {
      if (isPanning) {
        state.panX = panStart.origX + (ev.clientX - panStart.x);
        state.panY = panStart.origY + (ev.clientY - panStart.y);
        renderCanvas();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
        const cell = screenToCell(ev.clientX, ev.clientY);
        hoverCell = cell;
        if (cell.x >= 0 && cell.x < state.width && cell.y >= 0 && cell.y < state.height) {
          const rowNum = state.bottomUp ? (state.height - cell.y) : (cell.y + 1);
          const stitchNum = state.width - cell.x;
          const cIdx = state.grid[cell.y * state.width + cell.x];
          const sym = E.KNITTING_SYMBOLS[cIdx % E.KNITTING_SYMBOLS.length];
          const hex = (state.palette[cIdx] && state.palette[cIdx].hex) || '';
          $('statusCoord').textContent = `Ряд ${rowNum} · Петля ${stitchNum} · Цвет ${hex} [${sym}]`;
          if (isPointerDown && state.tool === 'brush') {
            applyToolAt(cell.x, cell.y, true);
          } else {
            renderCanvas();
          }
        } else {
          $('statusCoord').textContent = 'Наведите на петлю для просмотра координат';
          renderCanvas();
        }
      }
    });

    window.addEventListener('mouseup', () => {
      if (isPointerDown && state.tool === 'brush' && state.hasManualEdits) {
        updatePalettePanel();
        updateTrackerPanel();
      }
      isPointerDown = false;
      isPanning = false;
      updateToolButtons();
    });

    canvas.addEventListener('contextmenu', ev => ev.preventDefault());

    canvas.addEventListener('wheel', ev => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      const oldZoom = state.zoom;
      const nextZoom = Math.max(0.15, Math.min(8, oldZoom * factor));
      const scale = nextZoom / oldZoom;
      state.panX = mx - (mx - state.panX) * scale;
      state.panY = my - (my - state.panY) * scale;
      state.zoom = nextZoom;
      $('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
      renderCanvas();
    }, { passive: false });

    // Dropdown & modals
    $('btnExportMenu').addEventListener('click', ev => {
      ev.stopPropagation();
      $('btnExportMenu').parentElement.classList.toggle('open');
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('.dropdown.open').forEach(d => d.classList.remove('open'));
    });

    $('expPng').addEventListener('click', exportPNG);
    $('expSvg').addEventListener('click', exportSVG);
    $('expTxt').addEventListener('click', exportTXT);
    $('expPrint').addEventListener('click', exportPrint);
    $('expJson').addEventListener('click', () => {
      const payload = serializeProject();
      downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${safeFilename(state.projectTitle)}.knitproj.json`);
    });
    $('importProjectInput').addEventListener('change', ev => {
      const f = ev.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = e => {
        try {
          loadSerializedProject(JSON.parse(e.target.result));
        } catch (_) {
          alert('Неверный формат файла проекта');
        }
      };
      reader.readAsText(f);
      ev.target.value = '';
    });

    $('btnSaveProject').addEventListener('click', saveToLibrary);
    $('btnOpenProjects').addEventListener('click', openProjectsModal);
    $('btnCloseModal').addEventListener('click', () => { $('projectsModal').hidden = true; });
    $('projectsModal').addEventListener('click', ev => {
      if (ev.target === $('projectsModal')) $('projectsModal').hidden = true;
    });

    $('btnQuitApp').addEventListener('click', async () => {
      await fetch('/api/shutdown', { method: 'POST' }).catch(() => {});
      window.close();
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', ev => {
      if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT') return;
      if (ev.code === 'Space') {
        spacePressed = true;
        updateToolButtons();
        if (state.trackerActive) {
          ev.preventDefault();
          stepRow(1);
        }
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        undo();
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        redo();
      } else if (ev.key.toLowerCase() === 'b') { state.tool = 'brush'; updateToolButtons(); }
      else if (ev.key.toLowerCase() === 'g') { state.tool = 'fill'; updateToolButtons(); }
      else if (ev.key.toLowerCase() === 'i') { state.tool = 'picker'; updateToolButtons(); }
      else if (ev.key.toLowerCase() === 'h') { state.tool = 'pan'; updateToolButtons(); }
      else if (ev.key === 'ArrowUp' && state.trackerActive) { ev.preventDefault(); stepRow(1); }
      else if (ev.key === 'ArrowDown' && state.trackerActive) { ev.preventDefault(); stepRow(-1); }
    });
    window.addEventListener('keyup', ev => {
      if (ev.code === 'Space') {
        spacePressed = false;
        updateToolButtons();
      }
    });

    window.addEventListener('resize', () => {
      if (state.appMode === 'motif') renderMotifCanvas();
      else if (state.appMode === 'model3d') render3DCanvases();
      else renderCanvas();
    });

    // Mode Switcher
    document.querySelectorAll('.mode-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        switchAppMode(pill.dataset.appmode);
      });
    });

    // Contour Modal Events
    $('btnContourToggle').addEventListener('click', openContourModal);
    $('btn3dEditContour').addEventListener('click', openContourModal);
    $('btnCloseContour').addEventListener('click', () => { $('contourModal').hidden = true; });
    $('btnCancelContour').addEventListener('click', () => { $('contourModal').hidden = true; });
    $('btnApplyContour3D').addEventListener('click', () => applyContourSelection('model3d'));
    $('btnApplyContourChart').addEventListener('click', () => applyContourSelection('photo'));

    // Crop Modal Events
    $('btnCropToggle').addEventListener('click', openCropModal);
    $('btnCropReset').addEventListener('click', () => {
      if (!state.origRgba) return;
      state.isCropped = false;
      state.contourRgba = null;
      state.contourPoly = [];
      $('btnCropReset').hidden = true;
      setSourceImage(state.origRgba, state.origWidth, state.origHeight);
      reconvertFromSource(true);
      if (state.appMode === 'model3d') render3DWorkspace();
      else if (state.appMode === 'motif') renderMotifWorkspace();
    });
    $('btnCloseCrop').addEventListener('click', () => { $('cropModal').hidden = true; });
    $('btnCancelCrop').addEventListener('click', () => { $('cropModal').hidden = true; });
    $('btnApplyCrop').addEventListener('click', applyCropSelection);
  }

  function switchAppMode(mode) {
    state.appMode = (mode === 'motif' || mode === 'model3d') ? mode : 'photo';
    document.querySelectorAll('.mode-pill').forEach(p => {
      p.classList.toggle('active', p.dataset.appmode === state.appMode);
    });
    $('photoWorkspace').hidden = state.appMode !== 'photo';
    $('model3dWorkspace').hidden = state.appMode !== 'model3d';
    $('motifWorkspace').hidden = state.appMode !== 'motif';

    document.querySelectorAll('.photo-only-toolbar').forEach(el => {
      el.hidden = state.appMode !== 'photo';
    });
    if (state.appMode === 'motif') {
      $('projectNameDisplay').textContent = state.hasUserUploadedPhoto && state.motif.presetId === 'auto_photo'
        ? `Схема по фото: ${state.projectTitle}`
        : 'Сумка из цветочных мотивов (крючок)';
      renderMotifWorkspace();
    } else if (state.appMode === 'model3d') {
      $('projectNameDisplay').textContent = `3D-модель: ${state.projectTitle}`;
      render3DWorkspace();
    } else {
      $('projectNameDisplay').textContent = state.projectTitle;
      fitToScreen();
    }
  }

  // --- Contour Selection Modal (Lasso + Polygon) ---
  const contourState = {
    mode: 'freehand', // 'freehand' | 'poly'
    drawing: false,
    points: [], // normalized {x, y}
    scale: 1
  };

  function openContourModal() {
    if (!state.origRgba) return;
    $('contourModal').hidden = false;
    const cc = $('contourCanvas');
    const maxW = 780, maxH = 500;
    const scale = Math.min(1, maxW / state.origWidth, maxH / state.origHeight);
    contourState.scale = scale;
    cc.width = Math.max(1, Math.round(state.origWidth * scale));
    cc.height = Math.max(1, Math.round(state.origHeight * scale));
    contourState.points = state.contourPoly.length >= 3 ? state.contourPoly.slice() : [];

    if (!cc.dataset.bound) {
      cc.dataset.bound = '1';
      $('btnContourFreehand').addEventListener('click', () => {
        contourState.mode = 'freehand';
        $('btnContourFreehand').classList.add('active');
        $('btnContourPoly').classList.remove('active');
        $('contourModeHint').textContent = 'Зажмите левую кнопку мыши и обведите изделие или узор по контуру';
      });
      $('btnContourPoly').addEventListener('click', () => {
        contourState.mode = 'poly';
        $('btnContourPoly').classList.add('active');
        $('btnContourFreehand').classList.remove('active');
        $('contourModeHint').textContent = 'Кликайте по контуру рисунка, чтобы расставить угловые точки';
      });
      $('btnContourUndo').addEventListener('click', () => {
        if (contourState.mode === 'freehand') {
          contourState.points = contourState.points.slice(0, Math.max(0, contourState.points.length - 8));
        } else {
          contourState.points.pop();
        }
        drawContourCanvas();
      });
      $('btnContourClear').addEventListener('click', () => {
        contourState.points = [];
        drawContourCanvas();
      });

      const toNorm = ev => {
        const r = cc.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height))
        };
      };

      cc.addEventListener('mousedown', ev => {
        if (ev.button !== 0) return;
        const pt = toNorm(ev);
        if (contourState.mode === 'freehand') {
          contourState.drawing = true;
          contourState.points = [pt];
        } else {
          contourState.points.push(pt);
        }
        drawContourCanvas();
      });

      window.addEventListener('mousemove', ev => {
        if (!contourState.drawing || contourState.mode !== 'freehand') return;
        const pt = toNorm(ev);
        const last = contourState.points[contourState.points.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 0.012) {
          contourState.points.push(pt);
          drawContourCanvas();
        }
      });

      window.addEventListener('mouseup', () => {
        contourState.drawing = false;
      });
    }
    drawContourCanvas();
  }

  function drawContourCanvas() {
    const cc = $('contourCanvas');
    const c = cc.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = state.origWidth;
    tmp.height = state.origHeight;
    tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.origRgba), state.origWidth, state.origHeight), 0, 0);

    c.clearRect(0, 0, cc.width, cc.height);
    c.drawImage(tmp, 0, 0, cc.width, cc.height);

    const pts = contourState.points;
    $('contourPointsInfo').textContent = `Точек контура: ${pts.length}`;

    if (pts.length >= 2) {
      if (pts.length >= 3) {
        c.fillStyle = 'rgba(0, 0, 0, 0.48)';
        c.fillRect(0, 0, cc.width, cc.height);
        c.save();
        c.beginPath();
        pts.forEach((p, i) => {
          const x = p.x * cc.width, y = p.y * cc.height;
          if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
        });
        c.closePath();
        c.clip();
        c.drawImage(tmp, 0, 0, cc.width, cc.height);
        c.restore();
      }

      c.save();
      c.strokeStyle = '#ff6b4a';
      c.lineWidth = 2.5;
      c.setLineDash([6, 4]);
      c.beginPath();
      pts.forEach((p, i) => {
        const x = p.x * cc.width, y = p.y * cc.height;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      });
      if (pts.length >= 3) c.closePath();
      c.stroke();

      if (contourState.mode === 'poly' || pts.length < 18) {
        c.fillStyle = '#ffffff';
        c.strokeStyle = '#c84b31';
        c.setLineDash([]);
        c.lineWidth = 2;
        pts.forEach(p => {
          c.beginPath();
          c.arc(p.x * cc.width, p.y * cc.height, 4, 0, Math.PI * 2);
          c.fill();
          c.stroke();
        });
      }
      c.restore();
    }
  }

  function applyContourSelection(targetMode) {
    $('contourModal').hidden = true;
    if (!state.origRgba || !P3D) return;

    if (contourState.points.length >= 3) {
      state.contourPoly = contourState.points.slice();
      const cut = P3D.extractContourCutout(state.origRgba, state.origWidth, state.origHeight, state.contourPoly, [250, 247, 242]);
      state.contourRgba = cut.rgba;
      state.contourWidth = cut.width;
      state.contourHeight = cut.height;
      state.isCropped = true;
      $('btnCropReset').hidden = false;
      setSourceImage(cut.solidRgba, cut.width, cut.height);
      reconvertFromSource(true);
    } else {
      // Если контур не нарисовали — используем текущее фото целиком
      state.contourRgba = null;
      state.contourPoly = [];
    }

    switchAppMode(targetMode || 'model3d');
  }

  // --- 3D Multi-View Studio ---
  function init3DStudio() {
    if (!P3D) return;
    $('sel3dShape').addEventListener('change', ev => {
      state.model3d.shape = ev.target.value;
      render3DCanvases();
    });
    $('sel3dWrap').addEventListener('change', ev => {
      state.model3d.wrapMode = ev.target.value;
      render3DCanvases();
    });
    $('rng3dRelief').addEventListener('input', ev => {
      state.model3d.relief = Number(ev.target.value) / 100;
      $('lbl3dRelief').textContent = `${ev.target.value}%`;
      render3DCanvases();
    });
    $('inp3dBaseColor').addEventListener('input', ev => {
      state.model3d.baseHex = ev.target.value.toUpperCase();
      render3DCanvases();
    });

    document.querySelectorAll('.angle-presets [data-yaw], .stage-3d-sides .side-card').forEach(el => {
      el.addEventListener('click', () => {
        state.model3d.yawDeg = Number(el.dataset.yaw) || 0;
        state.model3d.pitchDeg = Number(el.dataset.pitch) || 8;
        render3DCanvases();
      });
    });

    // Interactive 360 drag rotation on main 3D canvas
    const mc = $('canvas3dMain');
    let drag3d = false, lastX = 0, lastY = 0;
    mc.addEventListener('mousedown', ev => {
      drag3d = true;
      lastX = ev.clientX;
      lastY = ev.clientY;
    });
    window.addEventListener('mousemove', ev => {
      if (!drag3d) return;
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      state.model3d.yawDeg = (state.model3d.yawDeg + dx * 0.65) % 360;
      state.model3d.pitchDeg = Math.max(-45, Math.min(55, state.model3d.pitchDeg + dy * 0.4));
      render3DMainOnly();
    });
    window.addEventListener('mouseup', () => { drag3d = false; });

    $('btn3dToChart').addEventListener('click', () => {
      reconvertFromSource(true);
      switchAppMode('photo');
    });
    $('btn3dToMotif').addEventListener('click', () => {
      state.motif.presetId = 'auto_photo';
      if ($('motifPresetSelect')) $('motifPresetSelect').value = 'auto_photo';
      switchAppMode('motif');
    });
    $('btn3dExportPng').addEventListener('click', export3DAllSidesPNG);
  }

  function get3DTexture() {
    if (state.contourRgba) {
      return {
        rgba: state.contourRgba,
        width: state.contourWidth,
        height: state.contourHeight,
        avgYarnRgb: E.hexToRgb(state.model3d.baseHex)
      };
    }
    if (state.srcRgba) {
      return {
        rgba: state.srcRgba,
        width: state.srcWidth,
        height: state.srcHeight,
        avgYarnRgb: E.hexToRgb(state.model3d.baseHex)
      };
    }
    return null;
  }

  function render3DWorkspace() {
    const tex = get3DTexture();
    const prev = $('model3dCutoutPreview');
    if (prev && tex) {
      const pctx = prev.getContext('2d');
      pctx.clearRect(0, 0, prev.width, prev.height);
      const tmp = document.createElement('canvas');
      tmp.width = tex.width;
      tmp.height = tex.height;
      tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(tex.rgba), tex.width, tex.height), 0, 0);
      const sc = Math.min(prev.width / tex.width, prev.height / tex.height);
      const dw = tex.width * sc, dh = tex.height * sc;
      pctx.drawImage(tmp, (prev.width - dw) / 2, (prev.height - dh) / 2, dw, dh);
    }
    if (state.contourPoly.length >= 3) {
      $('model3dStatusHint').textContent = `Выделен контур (${state.contourWidth}×${state.contourHeight} px). Нажмите «Сделать схему петель по модели» для расчёта петель.`;
    } else {
      $('model3dStatusHint').textContent = 'Сейчас показана вся картинка целиком. Нажмите «Выделить контуром», чтобы вырезать только изделие или мотив.';
    }
    render3DCanvases();
  }

  function render3DMainOnly() {
    if (!P3D) return;
    const tex = get3DTexture();
    const baseRgb = E.hexToRgb(state.model3d.baseHex);
    const mc = $('canvas3dMain');
    if (!mc) return;
    const rect = mc.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    mc.width = Math.floor(rect.width * dpr);
    mc.height = Math.floor(rect.height * dpr);
    const c = mc.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    P3D.render3DPreview(c, rect.width, rect.height, tex, {
      shape: state.model3d.shape,
      yawDeg: state.model3d.yawDeg,
      pitchDeg: state.model3d.pitchDeg,
      wrapMode: state.model3d.wrapMode,
      relief: state.model3d.relief,
      baseRgb,
      label: `Ракурс: ${Math.round(state.model3d.yawDeg)}°`
    });
  }

  function render3DCanvases() {
    if (!P3D) return;
    render3DMainOnly();
    const tex = get3DTexture();
    const baseRgb = E.hexToRgb(state.model3d.baseHex);
    const sides = [
      { id: 'canvas3dFront', yaw: 0, label: 'Спереди (0°)' },
      { id: 'canvas3dRight', yaw: 90, label: 'Справа (90°)' },
      { id: 'canvas3dBack', yaw: 180, label: 'Сзади (180°)' },
      { id: 'canvas3dLeft', yaw: -90, label: 'Слева (-90°)' }
    ];
    sides.forEach(s => {
      const sc = $(s.id);
      if (!sc) return;
      const rect = sc.parentElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      sc.width = Math.floor(rect.width * dpr);
      sc.height = Math.floor(rect.height * dpr);
      const c = sc.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      P3D.render3DPreview(c, rect.width, rect.height, tex, {
        shape: state.model3d.shape,
        yawDeg: s.yaw,
        pitchDeg: 8,
        wrapMode: state.model3d.wrapMode,
        relief: state.model3d.relief,
        baseRgb,
        label: s.label
      });
    });
  }

  function export3DAllSidesPNG() {
    if (!P3D) return;
    const tex = get3DTexture();
    const baseRgb = E.hexToRgb(state.model3d.baseHex);
    const out = document.createElement('canvas');
    out.width = 1600;
    out.height = 460;
    const c = out.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, out.width, out.height);
    const views = [
      { yaw: 0, label: 'Спереди' },
      { yaw: 90, label: 'Сбоку (справа)' },
      { yaw: 180, label: 'Сзади' },
      { yaw: -90, label: 'Сбоку (слева)' }
    ];
    views.forEach((v, i) => {
      const sub = document.createElement('canvas');
      sub.width = 400;
      sub.height = 460;
      P3D.render3DPreview(sub.getContext('2d'), 400, 460, tex, {
        shape: state.model3d.shape,
        yawDeg: v.yaw,
        pitchDeg: 8,
        wrapMode: state.model3d.wrapMode,
        relief: state.model3d.relief,
        baseRgb,
        label: v.label
      });
      c.drawImage(sub, i * 400, 0);
    });
    out.toBlob(blob => {
      if (blob) downloadBlob(blob, `${safeFilename(state.projectTitle)}_3D_4_storony.png`);
    }, 'image/png');
  }

  // --- Crop Modal Logic ---
  const cropState = { dragging: false, x0: 0, y0: 0, x1: 0, y1: 0, scale: 1 };

  function openCropModal() {
    if (!state.origRgba) return;
    $('cropModal').hidden = false;
    const cc = $('cropCanvas');
    const maxW = 780, maxH = 520;
    const scale = Math.min(1, maxW / state.origWidth, maxH / state.origHeight);
    cropState.scale = scale;
    cc.width = Math.max(1, Math.round(state.origWidth * scale));
    cc.height = Math.max(1, Math.round(state.origHeight * scale));
    cropState.x0 = Math.round(cc.width * 0.15);
    cropState.y0 = Math.round(cc.height * 0.15);
    cropState.x1 = Math.round(cc.width * 0.85);
    cropState.y1 = Math.round(cc.height * 0.85);

    if (!cc.dataset.bound) {
      cc.dataset.bound = '1';
      cc.addEventListener('mousedown', ev => {
        const r = cc.getBoundingClientRect();
        cropState.dragging = true;
        cropState.x0 = Math.max(0, Math.min(cc.width, (ev.clientX - r.left) * (cc.width / r.width)));
        cropState.y0 = Math.max(0, Math.min(cc.height, (ev.clientY - r.top) * (cc.height / r.height)));
        cropState.x1 = cropState.x0;
        cropState.y1 = cropState.y0;
        drawCropCanvas();
      });
      window.addEventListener('mousemove', ev => {
        if (!cropState.dragging) return;
        const r = cc.getBoundingClientRect();
        cropState.x1 = Math.max(0, Math.min(cc.width, (ev.clientX - r.left) * (cc.width / r.width)));
        cropState.y1 = Math.max(0, Math.min(cc.height, (ev.clientY - r.top) * (cc.height / r.height)));
        drawCropCanvas();
      });
      window.addEventListener('mouseup', () => {
        cropState.dragging = false;
      });
    }
    drawCropCanvas();
  }

  function drawCropCanvas() {
    const cc = $('cropCanvas');
    const c = cc.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = state.origWidth;
    tmp.height = state.origHeight;
    tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.origRgba), state.origWidth, state.origHeight), 0, 0);

    c.clearRect(0, 0, cc.width, cc.height);
    c.drawImage(tmp, 0, 0, cc.width, cc.height);

    const rx = Math.min(cropState.x0, cropState.x1);
    const ry = Math.min(cropState.y0, cropState.y1);
    const rw = Math.abs(cropState.x1 - cropState.x0);
    const rh = Math.abs(cropState.y1 - cropState.y0);

    c.fillStyle = 'rgba(0, 0, 0, 0.52)';
    c.fillRect(0, 0, cc.width, cc.height);
    if (rw > 4 && rh > 4) {
      c.save();
      c.beginPath();
      c.rect(rx, ry, rw, rh);
      c.clip();
      c.drawImage(tmp, 0, 0, cc.width, cc.height);
      c.restore();

      c.strokeStyle = '#ff6b4a';
      c.lineWidth = 2;
      c.strokeRect(rx, ry, rw, rh);
    }
  }

  function applyCropSelection() {
    const cc = $('cropCanvas');
    const rx = Math.min(cropState.x0, cropState.x1) / cropState.scale;
    const ry = Math.min(cropState.y0, cropState.y1) / cropState.scale;
    const rw = Math.abs(cropState.x1 - cropState.x0) / cropState.scale;
    const rh = Math.abs(cropState.y1 - cropState.y0) / cropState.scale;
    if (rw < 12 || rh < 12) {
      $('cropModal').hidden = true;
      return;
    }

    const sx = Math.max(0, Math.floor(rx));
    const sy = Math.max(0, Math.floor(ry));
    const sw = Math.min(state.origWidth - sx, Math.round(rw));
    const sh = Math.min(state.origHeight - sy, Math.round(rh));

    const tmp = document.createElement('canvas');
    tmp.width = state.origWidth;
    tmp.height = state.origHeight;
    tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.origRgba), state.origWidth, state.origHeight), 0, 0);
    const cropped = tmp.getContext('2d').getImageData(sx, sy, sw, sh);

    state.isCropped = true;
    $('btnCropReset').hidden = false;
    $('cropModal').hidden = true;
    setSourceImage(cropped.data, sw, sh);
    reconvertFromSource(true);
  }

  // --- Motif & Bag Crochet Studio ---
  function getActiveMotifLayout() {
    if (state.motif.presetId === 'auto_photo' && A && state.photoAnalysis && state.hasUserUploadedPhoto) {
      const dyn = A.buildDynamicLayoutFromAnalysis(state.photoAnalysis);
      return {
        isPhotoDriven: true,
        motifShape: dyn.motifShape,
        analysis: dyn.analysis,
        totalMotifs: dyn.totalMotifs,
        widthCm: dyn.widthCm,
        heightCm: dyn.heightCm,
        yarnGrams: dyn.yarnGrams,
        nodes: dyn.nodes,
        preset: {
          id: 'auto_photo',
          name: `Авто по фото: ${state.projectTitle}`,
          cols: dyn.cols * 2,
          bodyRows: dyn.rows,
          strapPattern: [Math.max(1, Math.floor(dyn.cols / 2))],
          motifDiameterCm: 8.0,
          yarnRec: 'Хлопок / полухлопок (125–160 м / 50 г)',
          hookSize: '3.0–3.5 мм'
        }
      };
    }
    const fallbackId = state.motif.presetId === 'auto_photo' ? 'hobo_standard' : state.motif.presetId;
    return M.generateHoboBagLayout(fallbackId);
  }

  function initMotifStudio() {
    if (!M) return;
    const sel = $('motifPresetSelect');
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto_photo';
    autoOpt.textContent = '✨ Авто по загруженному фото';
    sel.appendChild(autoOpt);
    M.BAG_PRESETS.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    });
    sel.value = state.motif.presetId;

    sel.addEventListener('change', ev => {
      state.motif.presetId = ev.target.value;
      if (state.motif.presetId === 'auto_photo' && state.photoAnalysis) {
        state.motif.petalHex = state.photoAnalysis.primaryHex;
        state.motif.centerHex = state.photoAnalysis.secondaryHex;
        $('inpPetalColor').value = state.motif.petalHex;
        $('inpCenterColor').value = state.motif.centerHex;
      }
      renderMotifWorkspace();
    });
    $('inpPetalColor').addEventListener('input', ev => {
      state.motif.petalHex = ev.target.value.toUpperCase();
      renderMotifWorkspace();
    });
    $('inpCenterColor').addEventListener('input', ev => {
      state.motif.centerHex = ev.target.value.toUpperCase();
      renderMotifWorkspace();
    });
    $('chkMotifNums').addEventListener('change', ev => {
      state.motif.showNums = ev.target.checked;
      renderMotifCanvas();
    });
    $('chkMotifSeams').addEventListener('change', ev => {
      state.motif.showSeams = ev.target.checked;
      renderMotifCanvas();
    });

    $('btnMotifPng').addEventListener('click', exportMotifPNG);
    $('btnMotifSvg').addEventListener('click', exportMotifSVG);
    $('btnMotifTxt').addEventListener('click', () => {
      const layout = getActiveMotifLayout();
      const txt = M.generateBagTextInstructions(layout, state.motif.petalHex, state.motif.centerHex);
      downloadBlob(new Blob([txt], { type: 'text/plain;charset=utf-8' }), `${safeFilename(state.projectTitle)}_motivy.txt`);
    });
    $('btnMotifPrint').addEventListener('click', () => {
      const off = buildMotifExportCanvas();
      const area = $('printArea');
      area.innerHTML = `<img src="${off.toDataURL('image/png')}" alt="Схема сумки из мотивов" />`;
      setTimeout(() => window.print(), 120);
    });
  }

  function renderMotifWorkspace() {
    const layout = getActiveMotifLayout();
    const p = layout.preset;
    const styleNote = layout.isPhotoDriven && layout.analysis
      ? ` · ${layout.analysis.styleLabel}`
      : '';
    $('motifSummaryBadge').innerHTML =
      `<strong>${layout.totalMotifs} мотивов</strong> · ~${layout.widthCm} × ${layout.heightCm} см · ~${layout.yarnGrams} г${styleNote}`;
    $('motifMaterialsBox').innerHTML =
      `<strong>Пряжа:</strong> ${p.yarnRec}<br/><strong>Крючок:</strong> ${p.hookSize}<br/><strong>Размер 1 мотива:</strong> ~${p.motifDiameterCm} см`;

    const leg = $('motifLegendList');
    leg.innerHTML = '';
    M.FLOWER_MOTIF_SPEC.legend.forEach(item => {
      const row = document.createElement('div');
      row.className = 'legend-row';
      row.innerHTML = `<span class="legend-sym">${item.symbol}</span><span><strong>${item.code}</strong> — ${item.desc}</span>`;
      leg.appendChild(row);
    });

    const rnd = $('motifRoundsList');
    rnd.innerHTML = '';
    M.FLOWER_MOTIF_SPEC.rounds.forEach(r => {
      const card = document.createElement('div');
      card.className = 'round-card';
      card.innerHTML = `<strong>${r.name}</strong> (<code>${r.abbr}</code>)<br/>${r.detail}`;
      rnd.appendChild(card);
    });

    const steps = $('motifAssemblySteps');
    steps.innerHTML = '';
    const stepsList = layout.isPhotoDriven
      ? [
          `Определено по фото «<strong>${escapeHtml(state.projectTitle)}</strong>»: ${layout.analysis.styleLabel}.`,
          `Цвета пряжи из фото: основной <code>${state.motif.petalHex}</code>, акцент <code>${state.motif.centerHex}</code>.`,
          `Сетка раскладки по пропорциям фото: <strong>${Math.floor(p.cols / 2)} × ${p.bodyRows}</strong> мотивов на каждую сторону (всего <strong>${layout.totalMotifs}</strong> шт.).`,
          `Соединяйте мотивы в последнем ряду за арки/углы, затем сшейте переднюю и заднюю панели.`
        ]
      : [
          `Свяжите <strong>${layout.totalMotifs}</strong> шестилепестковых мотивов (соединение удобно выполнять сразу во 2-м ряду в центральную петлю арки соседнего цветка).`,
          `Соберите <strong>корпус в кольцо</strong>: ${p.bodyRows} ряда по ${p.cols} мотивов в окружности (крайний правый столбец стыкуется с первым).`,
          `Сложите нижний ряд пополам и <strong>соедините дно</strong>: ${Math.floor(p.cols / 2)} передних мотивов с ${Math.floor(p.cols / 2)} задними.`,
          `Надвяжите <strong>лямки</strong> по центру спереди и сзади с плавным сужением (${p.strapPattern.join(' → ')} мотивов).`,
          `Соедините верхние мотивы передней и задней лямок на плече, при желании обвяжите край проймы 1 рядом СБН.`
        ];
    stepsList.forEach(html => {
      const li = document.createElement('li');
      li.innerHTML = html;
      steps.appendChild(li);
    });

    renderMotifCanvas();
  }

  function renderMotifCanvas() {
    const mc = $('motifCanvas');
    if (!mc) return;
    const rect = mc.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    mc.width = Math.floor(rect.width * dpr);
    mc.height = Math.floor(rect.height * dpr);
    const c = mc.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMotifScene(c, rect.width, rect.height);
  }

  function buildMotifExportCanvas() {
    const w = 1500, h = 920;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const c = off.getContext('2d');
    drawMotifScene(c, w, h);
    return off;
  }

  function exportMotifPNG() {
    const off = buildMotifExportCanvas();
    off.toBlob(blob => {
      if (blob) downloadBlob(blob, `${safeFilename(state.projectTitle)}_shema_motivy.png`);
    }, 'image/png');
  }

  function exportMotifSVG() {
    const layout = getActiveMotifLayout();
    const w = 1200, h = 760;
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
      `<rect width="100%" height="100%" fill="#ffffff"/>`,
      `<text x="40" y="42" font-family="Segoe UI, sans-serif" font-size="22" font-weight="bold" fill="#1f242b">${escapeHtml(layout.preset.name)}</text>`
    ];
    // Flower motif center at (270, 410)
    const cx = 270, cy = 410;
    parts.push(`<circle cx="${cx}" cy="${cy}" r="22" fill="none" stroke="#2d5a7b" stroke-width="2" stroke-dasharray="4,3"/>`);
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI * 2) / 12;
      const sx = cx + Math.cos(a) * 44;
      const sy = cy + Math.sin(a) * 44;
      parts.push(`<text x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="16" font-weight="bold" fill="#2d5a7b">+</text>`);
    }
    for (let p = 0; p < 6; p++) {
      const a = (p * Math.PI * 2) / 6 - Math.PI / 2;
      const px = cx + Math.cos(a) * 115;
      const py = cy + Math.sin(a) * 115;
      parts.push(`<ellipse cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" rx="26" ry="50" transform="rotate(${(p * 60)} ${px.toFixed(1)} ${py.toFixed(1)})" fill="${state.motif.petalHex}" stroke="#c84b31" stroke-width="2"/>`);
    }
    parts.push(`<circle cx="${cx}" cy="${cy}" r="18" fill="${state.motif.centerHex}" stroke="#555" stroke-width="1.5"/>`);

    // Hex / dynamic grid on right
    const cols = layout.isPhotoDriven ? Math.floor(layout.preset.cols / 2) : layout.preset.cols;
    const r = Math.min(28, 560 / (cols * 1.9));
    const dx = r * Math.sqrt(3);
    const dy = r * 1.55;
    const ox = 560, oy = 640;

    layout.nodes.forEach(n => {
      const x = ox + n.col * dx + ((layout.motifShape !== 'granny-square' && layout.motifShape !== 'filet-square') ? (n.row % 2) * (dx / 2) : 0);
      const y = oy - n.row * dy;
      if (layout.motifShape === 'granny-square' || layout.motifShape === 'filet-square') {
        parts.push(`<rect x="${(x - r * 0.72).toFixed(1)}" y="${(y - r * 0.72).toFixed(1)}" width="${(r * 1.44).toFixed(1)}" height="${(r * 1.44).toFixed(1)}" rx="4" fill="${state.motif.petalHex}" stroke="#6b5e52" stroke-width="1.4"/>`);
      } else {
        for (let p = 0; p < 6; p++) {
          const a = (p * Math.PI * 2) / 6;
          const px = x + Math.cos(a) * (r * 0.56);
          const py = y + Math.sin(a) * (r * 0.56);
          parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${(r * 0.34).toFixed(1)}" fill="${state.motif.petalHex}" stroke="#6b5e52" stroke-width="1"/>`);
        }
      }
      parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 0.28).toFixed(1)}" fill="${state.motif.centerHex}" stroke="#6b5e52" stroke-width="1"/>`);
      if (state.motif.showNums) {
        parts.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-family="Consolas, monospace" font-size="10" font-weight="bold" fill="#1f242b">${n.id}</text>`);
      }
    });
    parts.push('</svg>');
    downloadBlob(new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' }), `${safeFilename(state.projectTitle)}_shema.svg`);
  }

  function drawMotifScene(c, width, height) {
    const layout = getActiveMotifLayout();
    c.fillStyle = '#fbf9f5';
    c.fillRect(0, 0, width, height);

    const splitX = Math.round(width * 0.40);

    // Card 1: Motif Diagram (+ Photo inset if photo-driven)
    c.fillStyle = '#ffffff';
    c.strokeStyle = '#ddd3c5';
    c.lineWidth = 1.5;
    c.fillRect(16, 16, splitX - 24, height - 32);
    c.strokeRect(16, 16, splitX - 24, height - 32);

    c.fillStyle = '#1f242b';
    c.font = 'bold 16px "Segoe UI", sans-serif';
    c.textAlign = 'left';
    const isSquare = layout.motifShape === 'granny-square' || layout.motifShape === 'filet-square';
    c.fillText(isSquare ? '1. Схема квадратного мотива (крючок)' : '1. Схема цветочного мотива (крючок)', 32, 44);
    c.font = '12px "Segoe UI", sans-serif';
    c.fillStyle = '#666c75';
    c.fillText(
      layout.isPhotoDriven && layout.analysis
        ? `${layout.analysis.styleLabel} · цвета из фото`
        : '6 лепестков (кластеры 4 ССН) + арки из 3 ВП + стыки (•)',
      32, 64
    );

    const fcx = 16 + (splitX - 24) / 2;
    const fcy = height / 2 + 12;
    const scaleR = Math.min((splitX - 90) / 2, (height - 150) / 2, 165);

    if (isSquare) {
      drawSquareMotifDiagram(c, fcx, fcy, scaleR, state.motif.petalHex, state.motif.centerHex);
    } else {
      drawCrochetMotifDiagram(c, fcx, fcy, scaleR, state.motif.petalHex, state.motif.centerHex);
    }

    // Photo thumbnail + extracted color swatches in corner when photo-driven
    if (layout.isPhotoDriven && state.srcRgba) {
      const thumbSize = 68;
      const tx = 30;
      const ty = height - thumbSize - 32;
      const tmp = document.createElement('canvas');
      tmp.width = state.srcWidth;
      tmp.height = state.srcHeight;
      tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.srcRgba), state.srcWidth, state.srcHeight), 0, 0);
      c.save();
      c.strokeStyle = '#c9bdb0';
      c.strokeRect(tx - 1, ty - 1, thumbSize + 2, thumbSize + 2);
      c.drawImage(tmp, tx, ty, thumbSize, thumbSize);
      // Dominant color swatches next to thumbnail
      const cols = (layout.analysis && layout.analysis.dominantColors) || [];
      cols.slice(0, 4).forEach((col, i) => {
        c.fillStyle = col.hex;
        c.fillRect(tx + thumbSize + 8 + i * 20, ty + 2, 16, 16);
        c.strokeStyle = '#6b5e52';
        c.strokeRect(tx + thumbSize + 8 + i * 20, ty + 2, 16, 16);
      });
      c.fillStyle = '#444b54';
      c.font = '10.5px "Segoe UI", sans-serif';
      c.textAlign = 'left';
      c.fillText('Источник фото и палитра', tx + thumbSize + 8, ty + 34);
      c.restore();
    }

    // Card 2: Assembly Map
    const rx = splitX + 8;
    const rw = width - rx - 16;
    c.fillStyle = '#ffffff';
    c.strokeStyle = '#ddd3c5';
    c.fillRect(rx, 16, rw, height - 32);
    c.strokeRect(rx, 16, rw, height - 32);

    c.fillStyle = '#1f242b';
    c.font = 'bold 16px "Segoe UI", sans-serif';
    c.textAlign = 'left';
    c.fillText(
      layout.isPhotoDriven
        ? `2. Раскладка по фото (${layout.totalMotifs} мотивов)`
        : `2. Раскладка мотивов сумки (${layout.totalMotifs} шт.)`,
      rx + 18, 44
    );
    c.font = '12px "Segoe UI", sans-serif';
    c.fillStyle = '#666c75';
    c.fillText(`Передняя и задняя части в развёртке · ~${layout.widthCm} × ${layout.heightCm} см`, rx + 18, 64);

    if (layout.isPhotoDriven) {
      drawDynamicPhotoMotifGrid(c, rx + 24, 86, rw - 48, height - 130, layout);
    } else {
      drawHoboBagDiagram(c, rx + 24, 86, rw - 48, height - 130, layout);
    }
  }

  function drawSquareMotifDiagram(c, cx, cy, R, petalHex, centerHex) {
    c.save();
    c.fillStyle = petalHex;
    c.strokeStyle = '#8b7b6b';
    c.lineWidth = 1.6;
    c.fillRect(cx - R * 0.78, cy - R * 0.78, R * 1.56, R * 1.56);
    c.strokeRect(cx - R * 0.78, cy - R * 0.78, R * 1.56, R * 1.56);
    c.strokeStyle = '#2d5a7b';
    c.strokeRect(cx - R * 0.52, cy - R * 0.52, R * 1.04, R * 1.04);
    c.fillStyle = centerHex;
    c.strokeStyle = '#c84b31';
    c.beginPath();
    c.arc(cx, cy, R * 0.24, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = '#1f242b';
    c.font = 'bold 14px Consolas, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('◎', cx, cy);
    c.fillStyle = '#444b54';
    c.font = '11.5px "Segoe UI", sans-serif';
    c.fillText('Бабушкин квадрат / филейный раппорт (3 ряда ССН + ВП)', cx, cy + R + 22);
    c.restore();
  }

  function drawDynamicPhotoMotifGrid(c, boxX, boxY, boxW, boxH, layout) {
    const cols = Math.floor(layout.preset.cols / 2);
    const rows = layout.preset.bodyRows;
    const halfW = (boxW - 32) / 2;
    const cell = Math.min(halfW / cols, (boxH - 40) / rows, 64);
    const panelW = cols * cell;
    const panelH = rows * cell;
    const startY = boxY + (boxH - panelH) / 2;

    ['ПЕРЕДНЯЯ ПАНЕЛЬ', 'ЗАДНЯЯ ПАНЕЛЬ'].forEach((label, sideIdx) => {
      const startX = boxX + sideIdx * (halfW + 32) + (halfW - panelW) / 2;
      c.fillStyle = '#2d5a7b';
      c.font = 'bold 12px "Segoe UI", sans-serif';
      c.textAlign = 'center';
      c.fillText(label, startX + panelW / 2, startY - 12);

      let id = sideIdx * cols * rows + 1;
      for (let r = 0; r < rows; r++) {
        for (let col = 0; col < cols; col++) {
          const x = startX + col * cell + cell / 2;
          const y = startY + (rows - 1 - r) * cell + cell / 2;
          const rad = cell * 0.42;
          if (layout.motifShape === 'flower-hex') {
            for (let p = 0; p < 6; p++) {
              const a = (p * Math.PI * 2) / 6;
              c.fillStyle = state.motif.petalHex;
              c.strokeStyle = '#7b6f63';
              c.lineWidth = 1;
              c.beginPath();
              c.arc(x + Math.cos(a) * rad * 0.54, y + Math.sin(a) * rad * 0.54, rad * 0.34, 0, Math.PI * 2);
              c.fill();
              c.stroke();
            }
          } else {
            c.fillStyle = state.motif.petalHex;
            c.strokeStyle = '#7b6f63';
            c.lineWidth = 1.2;
            c.fillRect(x - rad * 0.86, y - rad * 0.86, rad * 1.72, rad * 1.72);
            c.strokeRect(x - rad * 0.86, y - rad * 0.86, rad * 1.72, rad * 1.72);
          }
          c.fillStyle = state.motif.centerHex;
          c.beginPath();
          c.arc(x, y, rad * 0.28, 0, Math.PI * 2);
          c.fill();
          c.stroke();

          if (state.motif.showNums) {
            c.fillStyle = '#1f242b';
            c.font = `bold ${Math.max(9, Math.round(rad * 0.35))}px Consolas, monospace`;
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(String(id), x, y + 0.5);
          }
          id++;
        }
      }
    });
  }

  function drawCrochetMotifDiagram(c, cx, cy, R, petalHex, centerHex) {
    // Soft petal silhouettes behind technical crochet symbols
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI * 2) / 6 - Math.PI / 2;
      c.save();
      c.translate(cx, cy);
      c.rotate(a);
      c.fillStyle = petalHex;
      c.strokeStyle = '#c9bdb0';
      c.lineWidth = 1.2;
      c.beginPath();
      c.ellipse(0, -R * 0.60, R * 0.20, R * 0.34, 0, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.restore();
    }

    // Center circle
    c.fillStyle = centerHex;
    c.strokeStyle = '#8b7b6b';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(cx, cy, R * 0.24, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Round 0: 5 chain ovals
    c.strokeStyle = '#1f242b';
    c.lineWidth = 1.5;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5;
      const ox = cx + Math.cos(a) * (R * 0.11);
      const oy = cy + Math.sin(a) * (R * 0.11);
      c.save();
      c.translate(ox, oy);
      c.rotate(a + Math.PI / 2);
      c.beginPath();
      c.ellipse(0, 0, 4.5, 2.5, 0, 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }

    // Round 1: 12 single crochets '+'
    c.fillStyle = '#2d5a7b';
    c.font = `bold ${Math.max(11, Math.round(R * 0.11))}px Consolas, monospace`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI * 2) / 12 - Math.PI / 2;
      c.fillText('+', cx + Math.cos(a) * (R * 0.28), cy + Math.sin(a) * (R * 0.28));
    }

    // Round 2: 6 clusters of 4 DC (ССН) + 3-chain arches + red join dots
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI * 2) / 6 - Math.PI / 2;
      const tipX = cx + Math.cos(a) * (R * 0.86);
      const tipY = cy + Math.sin(a) * (R * 0.86);
      const baseR = R * 0.36;

      c.strokeStyle = '#c84b31';
      c.lineWidth = 1.8;
      // 4 converging DC stems with crossbars
      [-0.18, -0.06, 0.06, 0.18].forEach(da => {
        const bx = cx + Math.cos(a + da) * baseR;
        const by = cy + Math.sin(a + da) * baseR;
        c.beginPath();
        c.moveTo(bx, by);
        c.lineTo(tipX, tipY);
        c.stroke();

        // DC crossbar
        const mx = (bx + tipX) * 0.5;
        const my = (by + tipY) * 0.5;
        const nx = -Math.sin(a + da) * 5;
        const ny = Math.cos(a + da) * 5;
        c.beginPath();
        c.moveTo(mx - nx, my - ny);
        c.lineTo(mx + nx, my + ny);
        c.stroke();
      });

      // Cluster cap dot
      c.fillStyle = '#c84b31';
      c.beginPath();
      c.arc(tipX, tipY, 3.5, 0, Math.PI * 2);
      c.fill();

      // 3-chain arch to next petal
      const nextA = ((i + 1) * Math.PI * 2) / 6 - Math.PI / 2;
      const nextTipX = cx + Math.cos(nextA) * (R * 0.86);
      const nextTipY = cy + Math.sin(nextA) * (R * 0.86);
      const midA = (a + nextA) / 2;
      const midX = cx + Math.cos(midA) * (R * 0.82);
      const midY = cy + Math.sin(midA) * (R * 0.82);

      c.strokeStyle = '#2d5a7b';
      c.lineWidth = 1.4;
      [0.25, 0.5, 0.75].forEach((t, idx) => {
        const px = (1 - t) * (1 - t) * tipX + 2 * (1 - t) * t * midX + t * t * nextTipX;
        const py = (1 - t) * (1 - t) * tipY + 2 * (1 - t) * t * midY + t * t * nextTipY;
        c.beginPath();
        c.ellipse(px, py, 5, 3, midA + Math.PI / 2, 0, Math.PI * 2);
        c.stroke();
        if (idx === 1) {
          // Join dot (СС)
          c.fillStyle = '#2d5a7b';
          c.beginPath();
          c.arc(px, py, 3, 0, Math.PI * 2);
          c.fill();
        }
      });
    }

    // Bottom caption
    c.fillStyle = '#444b54';
    c.font = '11.5px "Segoe UI", sans-serif';
    c.textAlign = 'center';
    c.fillText('Синие точки (•) — места соединения с соседними цветами', cx, cy + R + 22);
  }

  function drawHoboBagDiagram(c, boxX, boxY, boxW, boxH, layout) {
    const cols = layout.preset.cols;
    const half = Math.floor(cols / 2);
    const maxRow = Math.max(...layout.nodes.map(n => n.row));
    const totalRows = maxRow + 1;

    const r = Math.min(boxW / ((cols + 0.8) * Math.sqrt(3)), boxH / (totalRows * 1.58 + 1.2));
    const dx = r * Math.sqrt(3);
    const dy = r * 1.52;

    const gridW = (cols - 0.5) * dx;
    const gridH = maxRow * dy + 2 * r;
    const ox = boxX + (boxW - gridW) / 2 + r * 0.9;
    const oy = boxY + gridH - r;

    const posOf = n => ({
      x: ox + n.col * dx + (n.row % 2) * (dx / 2),
      y: oy - n.row * dy
    });

    // Divider line between Front (Перед) and Back (Спинка)
    const midX = ox + (half - 0.25) * dx;
    c.save();
    c.strokeStyle = '#9db4c4';
    c.setLineDash([6, 5]);
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(midX, boxY + 8);
    c.lineTo(midX, oy + r + 14);
    c.stroke();
    c.restore();

    c.fillStyle = '#2d5a7b';
    c.font = 'bold 12px "Segoe UI", sans-serif';
    c.textAlign = 'center';
    c.fillText('ПЕРЕДНЯЯ ЧАСТЬ', ox + ((half - 1) * dx) / 2, boxY + 6);
    c.fillText('ЗАДНЯЯ ЧАСТЬ (СПИНКА)', ox + (half + (half - 1) / 2) * dx, boxY + 6);

    // Seam indicators
    if (state.motif.showSeams) {
      c.save();
      c.strokeStyle = '#c84b31';
      c.lineWidth = 1.6;
      c.setLineDash([4, 3]);
      // Bottom fold indicator line
      c.beginPath();
      c.moveTo(ox - r * 0.6, oy + r + 10);
      c.lineTo(ox + (cols - 0.5) * dx, oy + r + 10);
      c.stroke();
      c.fillStyle = '#c84b31';
      c.font = '11px "Segoe UI", sans-serif';
      c.fillText('↕ Дно сумки: нижние лепестки передней и задней части соединяются попарно', ox + gridW / 2 - r * 0.5, oy + r + 24);

      // Shoulder seam label
      const topFront = layout.nodes.find(n => n.row === maxRow && n.side === 'front');
      const topBack = layout.nodes.find(n => n.row === maxRow && n.side === 'back');
      if (topFront && topBack) {
        const pf = posOf(topFront);
        const pb = posOf(topBack);
        c.beginPath();
        c.moveTo(pf.x, pf.y - r * 0.9);
        c.quadraticCurveTo((pf.x + pb.x) / 2, pf.y - r * 1.9, pb.x, pb.y - r * 0.9);
        c.stroke();
        c.fillText('Стык лямки на плече', (pf.x + pb.x) / 2, pf.y - r * 1.65);
      }
      c.restore();
    }

    // Draw each flower motif in the grid
    layout.nodes.forEach(n => {
      const { x, y } = posOf(n);
      const zoneStroke = n.zone === 'strap' ? '#c84b31' : n.zone === 'bottom' ? '#2d5a7b' : '#7b6f63';

      for (let p = 0; p < 6; p++) {
        const a = (p * Math.PI * 2) / 6;
        const px = x + Math.cos(a) * (r * 0.54);
        const py = y + Math.sin(a) * (r * 0.54);
        c.fillStyle = state.motif.petalHex;
        c.strokeStyle = zoneStroke;
        c.lineWidth = 1.1;
        c.beginPath();
        c.arc(px, py, r * 0.34, 0, Math.PI * 2);
        c.fill();
        c.stroke();
      }

      c.fillStyle = state.motif.centerHex;
      c.strokeStyle = zoneStroke;
      c.lineWidth = 1.1;
      c.beginPath();
      c.arc(x, y, r * 0.29, 0, Math.PI * 2);
      c.fill();
      c.stroke();

      if (state.motif.showNums) {
        c.fillStyle = '#1f242b';
        c.font = `bold ${Math.max(9, Math.round(r * 0.34))}px Consolas, monospace`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(String(n.id), x, y + 0.5);
      }
    });
  }

  function stepRow(delta) {
    state.currentRow = Math.max(1, Math.min(state.height, state.currentRow + delta));
    if (!state.trackerActive) {
      state.trackerActive = true;
      $('chkTrackerActive').checked = true;
    }
    updateTrackerPanel();
    renderCanvas();
  }

  function setZoom(next) {
    const rect = stage.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const clamped = Math.max(0.15, Math.min(8, next));
    const scale = clamped / state.zoom;
    state.panX = cx - (cx - state.panX) * scale;
    state.panY = cy - (cy - state.panY) * scale;
    state.zoom = clamped;
    $('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
    renderCanvas();
  }

  init();
})();
