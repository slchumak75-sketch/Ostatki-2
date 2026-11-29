(function () {
  'use strict';

  const E = window.KnittingEngine;

  const state = {
    projectId: '',
    projectTitle: 'Скандинавская снежинка',
    srcWidth: 0,
    srcHeight: 0,
    srcRgba: null,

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
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 900;
        let w = img.naturalWidth;
        let h = img.naturalHeight;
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
        state.projectTitle = file.name.replace(/\.[^.]+$/, '') || 'Моя схема';
        $('projectNameDisplay').textContent = state.projectTitle;
        setSourceImage(imgData.data, w, h);
        reconvertFromSource(true);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function setSourceImage(rgba, w, h) {
    state.srcRgba = rgba;
    state.srcWidth = w;
    state.srcHeight = h;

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

    const drawSymbols = (state.viewMode === 'color-symbol' || state.viewMode === 'bw-symbol') && cellW >= 10 && cellH >= 10;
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

        if (state.viewMode === 'bw-symbol') {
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

    // Drag & Drop on stage
    stage.addEventListener('dragover', ev => {
      ev.preventDefault();
      $('dropOverlay').classList.add('visible');
    });
    stage.addEventListener('dragleave', () => $('dropOverlay').classList.remove('visible'));
    stage.addEventListener('drop', ev => {
      ev.preventDefault();
      $('dropOverlay').classList.remove('visible');
      if (ev.dataTransfer.files[0]) loadImageFile(ev.dataTransfer.files[0]);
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

    window.addEventListener('resize', renderCanvas);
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
