(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MotifEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BAG_PRESETS = [
    {
      id: 'hobo_standard',
      name: 'Сумка-хобо «Ромашка» (как на фото, 38 мотивов)',
      cols: 10,
      bodyRows: 3,
      strapPattern: [2, 1, 1], // ряды лямки вверх на каждой стороне
      motifDiameterCm: 8.0,
      yarnGramsPerMotif: 7.5,
      hookSize: '3.5–4.0 мм',
      yarnRec: 'Хлопок 100% / Мерсеризованный хлопок / Рафия или полиэфирный шнур 2 мм (≈ 280–320 г)'
    },
    {
      id: 'hobo_compact',
      name: 'Компактная сумочка на плечо (26 мотивов)',
      cols: 8,
      bodyRows: 2,
      strapPattern: [2, 2, 1],
      motifDiameterCm: 8.5,
      yarnGramsPerMotif: 8.0,
      hookSize: '3.5–4.0 мм',
      yarnRec: 'Хлопок / Шнур 2 мм (≈ 210–240 г)'
    },
    {
      id: 'hobo_large',
      name: 'Большая пляжная сумка-хобо (52 мотива)',
      cols: 12,
      bodyRows: 3,
      strapPattern: [3, 2, 2, 1],
      motifDiameterCm: 8.0,
      yarnGramsPerMotif: 7.5,
      hookSize: '4.0 мм',
      yarnRec: 'Хлопок / Рафия (≈ 390–430 г)'
    }
  ];

  const FLOWER_MOTIF_SPEC = {
    title: 'Шестилепестковый цветочный мотив крючком',
    petals: 6,
    rounds: [
      {
        round: 0,
        name: 'Начало (кольцо)',
        abbr: 'КА или 5 ВП в кольцо',
        detail: 'Наберите 5 воздушных петель и замкните в кольцо соединительным столбиком (или сделайте кольцо амигуруми).'
      },
      {
        round: 1,
        name: 'Серединка (1-й ряд)',
        abbr: '1 ВП, 12 СБН, СС',
        detail: '1 воздушная петля подъёма, провяжите 12 столбиков без накида в кольцо, замкните ряд соединительным столбиком в 1-й СБН (12 п.).'
      },
      {
        round: 2,
        name: 'Лепестки (2-й ряд)',
        abbr: '6×[кластер 4 ССН, 3 ВП]',
        detail: 'В каждую 2-ю петлю (через 1 СБН) вяжите объёмный лепесток: пышный кластер из 4 столбиков с накидом (или 4 СС2Н) с общей вершиной, затем 3 воздушные петли. Всего 6 лепестков и 6 арок. При соединении с готовым мотивом замените среднюю ВП (2-ю из 3) на соединительный столбик в арку/вершину соседнего мотива.'
      }
    ],
    legend: [
      { symbol: '○', code: 'ВП', desc: 'Воздушная петля (цепочка / кольцо)' },
      { symbol: '+', code: 'СБН', desc: 'Столбик без накида' },
      { symbol: '⊤', code: 'ССН', desc: 'Столбик с 1 накидом' },
      { symbol: '▲', code: 'Кластер 4 ССН', desc: '4 столбика с накидом с общей вершиной (лепесток)' },
      { symbol: '•', code: 'СС', desc: 'Соединительный столбик (стык соседних мотивов)' }
    ]
  };

  /**
   * Генерирует точную сотовую (гексагональную) раскладку мотивов сумки-хобо.
   * Возвращает: { preset, nodes, edges, totalMotifs, widthCm, heightCm, yarnGrams }
   */
  function generateHoboBagLayout(presetId = 'hobo_standard') {
    const preset = BAG_PRESETS.find(p => p.id === presetId) || BAG_PRESETS[0];
    const cols = preset.cols;
    const half = Math.floor(cols / 2);
    const bodyRows = preset.bodyRows;

    const nodes = [];
    const nodeMap = new Map();

    const addNode = (col, row, zone, side) => {
      const key = `${col},${row}`;
      if (nodeMap.has(key)) return;
      const node = {
        id: nodes.length + 1,
        col,
        row,
        zone, // 'bottom' | 'body' | 'strap'
        side  // 'front' | 'back'
      };
      nodes.push(node);
      nodeMap.set(key, node);
    };

    // 1. Основной корпус (сверху вниз в массиве, row 0 = дно, row bodyRows-1 = верх корпуса)
    for (let r = 0; r < bodyRows; r++) {
      for (let c = 0; c < cols; c++) {
        const side = c < half ? 'front' : 'back';
        const zone = r === 0 ? 'bottom' : 'body';
        addNode(c, r, zone, side);
      }
    }

    // 2. Лямки (сужение по центру передней и задней сторон)
    const frontCenter = Math.floor(half / 2);
    const backCenter = half + Math.floor(half / 2);

    preset.strapPattern.forEach((count, sIdx) => {
      const r = bodyRows + sIdx;
      const parityShift = (r % 2 === 0 && count === 1) ? 1 : 0;
      const startOffset = Math.floor((count - 1) / 2);
      for (let i = 0; i < count; i++) {
        const fc = frontCenter - startOffset + i + parityShift;
        const bc = backCenter - startOffset + i + parityShift;
        if (fc >= 0 && fc < half) addNode(fc, r, 'strap', 'front');
        if (bc >= half && bc < cols) addNode(bc, r, 'strap', 'back');
      }
    });

    // Вычисляем рёбра соединений в сотовой сетке (включая зацикливание по кольцу col=0 <-> col=cols-1)
    const edges = [];
    const seenEdges = new Set();
    const pushEdge = (a, b, type) => {
      const id1 = Math.min(a.id, b.id);
      const id2 = Math.max(a.id, b.id);
      const key = `${id1}-${id2}-${type}`;
      if (seenEdges.has(key)) return;
      seenEdges.add(key);
      edges.push({ from: a.id, to: b.id, type });
    };

    for (const n of nodes) {
      const parity = n.row & 1;
      // Соседи в сотовой сетке (even-r offset):
      // Горизонтальный сосед справа (с зацикливанием в корпусе)
      const rightCol = (n.col + 1) % cols;
      const wrap = n.col + 1 >= cols;
      const rightNeighbor = nodeMap.get(`${rightCol},${n.row}`);
      if (rightNeighbor && (!wrap || n.zone !== 'strap')) {
        pushEdge(n, rightNeighbor, wrap ? 'ring-seam' : 'direct');
      }

      // Верхние соседи (row + 1)
      const upCols = parity === 0 ? [n.col - 1, n.col] : [n.col, n.col + 1];
      for (const uc of upCols) {
        const wrappedCol = ((uc % cols) + cols) % cols;
        const isWrap = uc < 0 || uc >= cols;
        const upN = nodeMap.get(`${wrappedCol},${n.row + 1}`);
        if (upN && (!isWrap || (n.zone !== 'strap' && upN.zone !== 'strap'))) {
          pushEdge(n, upN, isWrap ? 'ring-seam' : 'direct');
        }
      }
    }

    // Дно сумки: передний нижний ряд (0..half-1) соединяется с задним нижним рядом (cols-1..half)
    for (let c = 0; c < half; c++) {
      const f = nodeMap.get(`${c},0`);
      const b = nodeMap.get(`${cols - 1 - c},0`);
      if (f && b) pushEdge(f, b, 'bottom-fold');
    }

    // Верхушки лямок соединяются на плече
    const topRow = bodyRows + preset.strapPattern.length - 1;
    const frontTop = nodes.filter(n => n.row === topRow && n.side === 'front');
    const backTop = nodes.filter(n => n.row === topRow && n.side === 'back');
    for (let i = 0; i < Math.min(frontTop.length, backTop.length); i++) {
      pushEdge(frontTop[i], backTop[i], 'shoulder-join');
    }

    const totalMotifs = nodes.length;
    const widthCm = Math.round(half * preset.motifDiameterCm);
    const heightCm = Math.round((bodyRows + preset.strapPattern.length) * preset.motifDiameterCm * 0.86);
    const yarnGrams = Math.round(totalMotifs * preset.yarnGramsPerMotif);

    return {
      preset,
      nodes,
      edges,
      totalMotifs,
      widthCm,
      heightCm,
      yarnGrams
    };
  }

  function generateBagTextInstructions(layout, petalHex = '#F5EFE2', centerHex = '#D9C8B0') {
    const p = layout.preset;
    const frontCount = layout.nodes.filter(n => n.side === 'front').length;
    const backCount = layout.nodes.filter(n => n.side === 'back').length;
    const lines = [
      `СХЕМА ВЯЗАНИЯ: ${p.name}`,
      `Всего мотивов: ${layout.totalMotifs} шт. (Перед: ${frontCount} шт., Спинка: ${backCount} шт.)`,
      `Ориентировочный размер сумки: ~${layout.widthCm} × ${layout.heightCm} см (диаметр 1 цветка ~${p.motifDiameterCm} см)`,
      `Цвет лепестков: ${petalHex}, цвет серединки: ${centerHex}`,
      `Рекомендуемые материалы: ${p.yarnRec}, крючок ${p.hookSize}`,
      `Примерный расход пряжи: ~${layout.yarnGrams} г`,
      '',
      '=== ОПИСАНИЕ 1 ЦВЕТОЧНОГО МОТИВА ==='
    ];
    FLOWER_MOTIF_SPEC.rounds.forEach(r => {
      lines.push(`${r.name} [${r.abbr}]: ${r.detail}`);
    });
    lines.push(
      '',
      '=== СБОРКА СУМКИ-ХОБО ===',
      `1. Свяжите ${layout.totalMotifs} шестилепестковых мотивов (соединять удобно в последнем ряду через среднюю воздушную петлю между лепестками или сшить иглой с обратной стороны).`,
      `2. Корпус (ряды 1–${p.bodyRows}): соедините по ${p.cols} мотивов в замкнутое кольцо на высоту ${p.bodyRows} рядов.`,
      `3. Дно сумки: сложите нижний ряд (ряд 1) пополам и соедините нижние свободные лепестки передней и задней частей (по ${Math.floor(p.cols / 2)} мотивов с каждой стороны).`,
      `4. Лямка-ручка: спереди и сзади в центральной части надвяжите сужающиеся лямки (${p.strapPattern.join(' → ')} мотивов в ширину).`,
      '5. Плечевой шов: соедините верхние мотивы передней и задней лямок между собой.',
      '6. Обвязка (по желанию): обвяжите край проймы и ручки 1 рядом столбиков без накида или «рачьим шагом» для укрепления края.'
    );
    return lines.join('\n');
  }

  return {
    BAG_PRESETS,
    FLOWER_MOTIF_SPEC,
    generateHoboBagLayout,
    generateBagTextInstructions
  };
});
