(() => {
  'use strict';

  const VIRTUAL_THRESHOLD = 400;
  const VIRTUAL_WINDOW = 180;
  const VIRTUAL_OVERSCAN = 55;
  // Батч-69: шаг строки калибруется по фактической отрисовке
  // (calibrateRowPitch): если реальный шаг не 24px, вся виртуальная
  // математика обязана идти от измеренного, иначе курсор «съезжает».
  let VIRTUAL_ROW_HEIGHT = 24;
  const AUTOSAVE_INTERVAL_MS = 3 * 60 * 1000;
  const ruCollator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
  const activeControllers = new Set();
  let isClearingDatabase = false;
  let isClosingConfirmed = false;
  // Батч-44: режим подсказки рекомендованного заказа у «Подсветить заказ».
  let orderHintActive = false;
  let orderHintRow = null;
  const hideOrderHint = () => {
    orderHintRow = null;
    const pop = el('orderHintPopover');
    if (pop) pop.classList.add('hidden');
  };
  let isDownloadingFile = false;
  let vScrollRaf = null;


  const state = {
    colFilters: {},
    clientEpoch: 0,
    report: null,
    rowMap: new Map(),
    stockByProduct: new Map(),
    stockSearchProducts: [],
    stockSimilarityPercent: 80,
    stockSearchMode: 'other',
    // Квадратик «×» по умолчанию выключен (зелёный): подсказки «Другой склад»
    // включаются только явным нажатием квадрата.
    stockHintsDisabled: true,
    canSaveInPlace: false,
    desktopMode: false,
    sourceFileName: '',
    savedFileName: '',
    lastSavedAt: '',
    isSavingDb: false,
    hasUnsavedChanges: false,
    planStartDate: '',
    filteredItems: [],
    selectedExcelRow: null,
    sortKey: 'finalOrderQty',
    sortDir: 'desc',
    page: 1,
    pageSize: 100,
    activeTab: 'table',
    debounceTimer: null,
    searchDebounceTimer: null,
    pendingOverrides: new Map(),
    orderTextOverrides: new Map(),
    supplierOriginals: {},
    nameOverrides: {},
    filledOrderScopes: new Set(),
    autoFilledQuantities: {},
    highlightedOrderRows: new Set(),
    highlightZeroStock: false,
    mailSentMarks: {},
    orderTransferRows: new Set(),
    orderJournal: new Map(),
    orderJournalByKey: new Map(),
    extendedOrderSuppliers: new Set(),
    saveWorkbookDir: '',
    saveEtalonDir: '',
    saveJournalDir: '',
    mailSettings: {},
    reportParams: null,
    checkedSuppliers: new Set(),
    msFilters: {
      warehouse: new Set(),
      group: new Set(),
      sku: new Set(),
      nomenclature: new Set(),
      plus: new Set(),
      rating: new Set(),
      status: new Set(),
    },
    msOptions: {
      warehouse: [],
      group: [],
      sku: [],
      nomenclature: [],
      plus: [],
      rating: [],
      status: [],
    },
    msLimits: {
      warehouse: 500,
      group: 500,
      sku: 500,
      nomenclature: 500,
      plus: 500,
      rating: 500,
      status: 500,
    },
    searchNameLimit: 300,
    staryoMode: false,
    staryoRows: new Set(),
    sales12Only: true,
    unmarkedOnly: true,
    comparison: null,

    lastLoadedFile: null,
    justResizedColumn: false,
    vStart: 0,
    vEnd: 0,
    overstockLimit: 500,
    ovSortKey: 'overstockValue',
    ovSortDir: 'desc',
    ovColWidths: null,
  };

  let referenceDate='',referenceName='',referenceError='',referenceLoading=false,dialogBusy=false,workRevision=0;
  function renderSafetyStatus(){
    const target=el('safetyStatus');if(!target)return;
    const refPart=referenceName?`Эталон сохранён${referenceDate?' • '+new Date(referenceDate).toLocaleString('ru-RU'):''}`:'Эталон не загружен';
    target.textContent=`${refPart}${referenceLoading?' • Загрузка эталона…':''}${referenceError?` • Ошибка загрузки: ${referenceError}`:''}${state.isSavingDb?' • Сохранение…':''}${state.report && state.hasUnsavedChanges?' • Есть несохранённые изменения':''}`;
  }
  function safetyDialog(title,lines,fields='',validate=null,opts={}) {
    if(dialogBusy)return Promise.resolve(false);
    dialogBusy=true;const box=el('safetyDialog'),before=document.activeElement;
    el('safetyDialogTitle').textContent=title;el('safetyDialogText').textContent=lines;
    el('safetyDialogFields').innerHTML=fields;box.classList.remove('hidden');el('safetyDialogNo').focus();
    // opts.cancel добавляет настоящую «Отмену» (Esc тоже отменяет), «Нет» остаётся явным отказом.
    let cancelBtn=null;
    if(opts.cancel){
      el('safetyDialogNo').textContent='Нет';
      cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.className='btn btn-ghost';cancelBtn.id='safetyDialogCancel';cancelBtn.textContent='Отмена';
      el('safetyDialogNo').before(cancelBtn);
    } else el('safetyDialogNo').textContent='Отмена';
    // Батч-59: opts.choices — вместо «Подтвердить» показываются кнопки выбора
    // (например, склады с суммами заказа); «Отмена» остаётся третьей кнопкой.
    const choiceBtns=[];
    if(Array.isArray(opts.choices)&&opts.choices.length){
      el('safetyDialogYes').classList.add('hidden');
      for(const choice of opts.choices){
        const b=document.createElement('button');b.type='button';b.className=choice.className||'btn btn-beige';b.textContent=choice.label;
        el('safetyDialogYes').before(b);choiceBtns.push(b);
      }
    }
    return new Promise(resolve=>{
      const finish=value=>{if(value===true && validate && !validate())return;box.classList.add('hidden');dialogBusy=false;el('safetyDialogYes').onclick=null;el('safetyDialogNo').onclick=null;cancelBtn?.remove();choiceBtns.forEach(b=>b.remove());el('safetyDialogYes').classList.remove('hidden');box.removeEventListener('keydown',key);before?.focus();resolve(value);};
      const key=e=>{if(e.key==='Escape'){e.stopPropagation();finish(opts.cancel?-1:false);}if(e.key==='Tab'){const controls=[...box.querySelectorAll('button,input,select')].filter(x=>!x.disabled);if(e.shiftKey&&document.activeElement===controls[0]){e.preventDefault();controls.at(-1).focus();}else if(!e.shiftKey&&document.activeElement===controls.at(-1)){e.preventDefault();controls[0].focus();}}};
      box.addEventListener('keydown',key);el('safetyDialogYes').onclick=()=>finish(true);el('safetyDialogNo').onclick=()=>finish(false);if(cancelBtn)cancelBtn.onclick=()=>finish(-1);choiceBtns.forEach((b,i)=>{b.onclick=()=>finish(opts.choices[i].value);});
    });
  }
  async function inspectWorkbook(file,fileName){
    let response;
    if(file){const form=new FormData();form.append('file',file);response=await fetch('api/workbook/check',{method:'POST',body:form});}
    else response=await fetch('api/workbook/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fileName})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Не удалось проверить ведомость');
    if(!Number.isFinite(data.items))throw new Error('Сервер не вернул результат проверки');
    return safetyDialog('Проверка ведомости перед загрузкой',`Файл: ${data.fileName}\nПериод: ${data.first} — ${data.last}\nПозиций: ${data.items}\nСклады: ${(data.warehouses||[]).join(', ')}\nПовторяющихся строк: ${data.duplicates}\nБез положительной цены: ${data.noPrices}\n\nНовая номенклатура при сравнении будет показана с отдельным пояснением.\nПродолжить загрузку? Текущая ведомость будет заменена.`);
  }
  async function downloadSafetyFile(path,name){
    const res=await fetch(path);if(!res.ok){const data=await res.json();throw new Error(data.error||'Ошибка выгрузки');}
    const url=URL.createObjectURL(await res.blob()),a=document.createElement('a');a.href=url;a.download=name;isDownloadingFile=true;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>{URL.revokeObjectURL(url);isDownloadingFile=false;},1500);
  }
  let referenceApprovedDay = null;
  // «Конфигурация» (btnConfigurePanel) управляет телом планирования независимо от «Параметров»:
  // после её использования повторное открытие панели не должно принудительно показывать тело.
  let paramsBodyUserManaged = false;
  function syncPlanningChrome(panelOpen, bodyOpen) {
    requestAnimationFrame(() => snapTableViewportToRows());
    el('paramsPanel').classList.toggle('hidden', !panelOpen);
    el('paramsBody').classList.toggle('hidden', !bodyOpen);
    el('btnToggleAdvanced')?.setAttribute('aria-expanded', String(panelOpen));
    if (el('btnToggleAdvanced')) el('btnToggleAdvanced').textContent = panelOpen ? 'Параметры ▾' : 'Параметры ▸';
    el('btnConfigurePanel')?.setAttribute('aria-expanded', String(bodyOpen));
    el('btnConfigurePanel')?.classList.toggle('btn-active-toggle', bodyOpen);
  }
  function localCalendarDay() {
    const now=new Date();return `${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`;
  }
  function canLoadWorkbook() {return etalonLoaded && referenceApprovedDay===localCalendarDay();}
  let lastWorkbookReady = null;
  function syncWorkbookGate() {
    if(referenceApprovedDay!==null && referenceApprovedDay!==localCalendarDay())referenceApprovedDay=null;
    const ready=canLoadWorkbook();
    // Секундный таймер не должен переписывать DOM без изменений состояния.
    if(ready===lastWorkbookReady)return ready;
    lastWorkbookReady=ready;
    // Buttons stay usable without a loaded reference; colours only hint at freshness.
    for(const id of ['btnUpload','btnLoadSavedDb']){
      const button=el(id);button.disabled=false;button.setAttribute('aria-disabled','false');
      button.classList.add('workbook-ready');
      button.title=ready?'Эталон загружен в этом запуске сегодня.':'Эталон за сегодня не загружен. Новая ведомость будет загружена без сравнения с эталоном.';
    }
    return ready;
  }
  function approveReferenceLoad(){referenceApprovedDay=localCalendarDay();syncWorkbookGate();}
  let etalonLoaded = false;
  let pendingWorkbookAfterEtalon = false;
  function updateEtalon(data) {
    resetActionHistory();
    referenceError = '';
    etalonLoaded = Boolean(data.etalonLoaded);
    if (data.etalonProperties) etalonPropertyKeys = data.etalonProperties;
    referenceDate=etalonLoaded?(data.etalonSavedAt || data.savedAt || referenceDate):'';referenceName=etalonLoaded?(data.etalonFileName || data.fileName || referenceName):'';renderSafetyStatus();
    syncWorkbookGate();
    if(state.report){refreshExcelTable();renderOverstockView(state.report);}
  }
  let nomenclatureProperties = {};
  // Батч-70: ключи действующего эталона — чтобы новый товар (которого в
  // эталоне нет) никогда не получал птичку «+» автоматически.
  let etalonPropertyKeys = {};
  // Остаток на момент постановки отметки «+» (батч-35): если остаток вырос — отметка снимается.
  let markStocks = {};
  let nomenclatureRecords = {};
  function captureNomenclatureRecords() {
    for (const it of state.report?.items || []) {
      const key=propertyKey(it);
      nomenclatureRecords[key]={warehouse:it.warehouse||'',sku:it.sku||'',name:it.name||'',group:it.group||'',checked:Boolean(nomenclatureProperties[key]),rating:Number(it.salesSegment)||0,stock:Number(it.closingStock)||0};
    }
    for (const [key,record] of Object.entries(nomenclatureRecords)) {
      if (Object.hasOwn(nomenclatureProperties,key)) record.checked=Boolean(nomenclatureProperties[key]);
    }
    return nomenclatureRecords;
  }
  async function downloadNomenclature(path,name) {
    if(state.desktopMode) {
      return await apiPost(path,{}, {unabortable:true});
    }
    const res=await fetch(path,{cache:'no-store'});
    if (!res.ok) throw new Error(await res.text());
    const disposition=res.headers?.get('Content-Disposition') || '';
    const fileName=disposition.match(/filename\*=UTF-8''([^;]+)/i);
    name=name || (fileName ? decodeURIComponent(fileName[1]) : `Эталон, ${new Date().toLocaleDateString('ru-RU')}.xlsx`);
    const url=URL.createObjectURL(await res.blob());
    const link=document.createElement('a');link.href=url;link.download=name;
    isDownloadingFile=true;document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>{URL.revokeObjectURL(url);isDownloadingFile=false;},1500);
  }
  const retiredGlobalPropertyKeys = new Set();
  let propertiesQueue = Promise.resolve();
  let acknowledgedProperties = {};
  let propertiesDirty = false;
  let propertiesRevision = 0;
  function propertyKey(it) {
    const sku = String(it.sku || '').trim();
    return sku ? JSON.stringify(['sku', sku, String(it.warehouse || '').trim()]) : JSON.stringify(['name', String(it.group || '').trim(), String(it.name || '').trim(), String(it.warehouse || '').trim()]);
  }
  function applyNomenclatureProperties() {
    if (!state.report) return;
    // Однократный перенос старых общих отметок в отдельные свойства известных складов.
    const migrated = new Set();
    for (const it of state.report.items) {
      const parts = JSON.parse(propertyKey(it)); parts.pop();
      const oldKey = JSON.stringify(parts);
      if (Object.hasOwn(nomenclatureProperties, oldKey)) {
        const key = propertyKey(it);
        if (!Object.hasOwn(nomenclatureProperties, key)) nomenclatureProperties[key] = nomenclatureProperties[oldKey];
        migrated.add(oldKey);
      }
    }
    for (const key of migrated) { delete nomenclatureProperties[key]; retiredGlobalPropertyKeys.add(key); }
    if (migrated.size) { propertiesDirty = true; propertiesRevision += 1; }
    for (const it of state.report.items) {
      const key = propertyKey(it);
      if (!Object.hasOwn(nomenclatureProperties, key)) continue;
      if (nomenclatureProperties[key]) {
        // Б70: птички «+» — только ручные. Товар, которого нет в эталоне
        // (новый), автоматически не отмечается; поставленная вручную в
        // этом сеансе птичка (строка уже в staryoRows) не трогается.
        if (etalonLoaded && !Object.hasOwn(etalonPropertyKeys, key) && !state.staryoRows.has(it.excelRow)) continue;
        state.staryoRows.add(it.excelRow);
        if (it._unmarkedAutoOrderQty === undefined) it._unmarkedAutoOrderQty = it.autoOrderQty;
        it.autoOrderQty = 0;
        if (it.manualOverride == null && !state.pendingOverrides.has(it.excelRow)) { it.finalOrderQty = 0; supplierSumsDirty = true; }
      } else {
        state.staryoRows.delete(it.excelRow);
        if (it._unmarkedAutoOrderQty !== undefined) {
          it.autoOrderQty = it._unmarkedAutoOrderQty;
          if (it.manualOverride == null && !state.pendingOverrides.has(it.excelRow)) { it.finalOrderQty = 0; supplierSumsDirty = true; }
          delete it._unmarkedAutoOrderQty;
        }
      }
    }
  }
  // Батч-35: автоснятие отметок «+», если остаток позиции вырос по сравнению
  // с остатком на момент отметки. Новые позиции, наследующие ключ отмеченного
  // товара (без артикула ключ строится по наименованию), проверяются так же.
  // Позиции без сохранённого остатка (отметки старых версий) получают базу
  // тихо, при первой загрузке новой версии.
  function autoUnmarkGrownStock() {
    if (!state.report) return 0;
    const removed = [];
    for (const it of state.report.items) {
      const key = propertyKey(it);
      if (nomenclatureProperties[key] !== true) continue;
      const stock = Number(it.closingStock) || 0;
      const base = markStocks[key];
      if (base === undefined || !Number.isFinite(base)) {
        markStocks[key] = stock;
        propertiesDirty = true; propertiesRevision += 1;
        continue;
      }
      if (stock > base + 1e-9) {
        nomenclatureProperties[key] = false;
        delete markStocks[key];
        state.staryoRows.delete(it.excelRow);
        if (it._unmarkedAutoOrderQty !== undefined) {
          it.autoOrderQty = it._unmarkedAutoOrderQty;
          if (it.manualOverride == null && !state.pendingOverrides.has(it.excelRow)) { it.finalOrderQty = 0; supplierSumsDirty = true; }
          delete it._unmarkedAutoOrderQty;
        }
        removed.push(it);
        propertiesDirty = true; propertiesRevision += 1;
      }
    }
    if (removed.length) {
      showToast(`Автоматически сняты отметки «+» (остаток вырос): ${removed.length} поз.`);
      rememberNomenclatureProperties(removed);
      syncProperties().catch(() => {});
    }
    return removed.length;
  }
  function rememberNomenclatureProperties(items = state.report?.items || []) {
    if (!state.report) return;
    // Свойство относится только к товару на конкретном складе.
    for (const it of items) {
      const checked = state.staryoRows.has(it.excelRow);
      const key = propertyKey(it);
      if (checked !== Boolean(nomenclatureProperties[key])) nomenclatureProperties[key] = checked;
    }
    applyNomenclatureProperties();
    propertiesRevision += 1;
    propertiesDirty = true;
    state.hasUnsavedChanges = true;
  }
  let propertyRowOrder = null;
  function keepPropertyRowsStable(update) {
    const previous = propertyRowOrder;
    const scroll = el('tableScrollContainer').scrollTop;
    propertyRowOrder = new Map(state.filteredItems.map((it, index) => [it.excelRow, index]));
    try { return update(); }
    finally {
      propertyRowOrder = previous;
      el('tableScrollContainer').scrollTop = scroll;
    }
  }

  function formatStorageStatus(name,savedAt) {
    const date=new Date(savedAt);
    const stamp=savedAt && !Number.isNaN(date.getTime()) ? date.toLocaleString('ru-RU',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}) : 'дата сохранения неизвестна';
    return name ? `${String(name).split(/[\\/]/).pop()} • ${stamp}` : 'Ещё не сохранено';
  }
  function storageStatus(id,name,savedAt) {
    el(id).textContent=formatStorageStatus(name,savedAt);
    el(id).removeAttribute('title');
  }
  let comparisonGeneration=0;
  function exitComparison(refresh=false) {
    comparisonGeneration+=1;
    const wasActive=Boolean(state.comparison);
    if(wasActive)hideRatingChartPopover();
    state.comparison=null;
    // Property labels are meaningful only while comparing; keep ordinary filters clean.
    if (Object.hasOwn(state.colFilters,'name') && state.colFilters.name.every(value => COMPARISON_PROPERTY_LABELS.includes(value))) delete state.colFilters.name;
    el('comparisonHint')?.classList.add('hidden');
    el('btnCompareEtalon')?.setAttribute('aria-pressed','false');
    el('btnCompareEtalon')?.classList.remove('property-filter-active');
    if(refresh && wasActive && state.report) {refreshExcelTable();renderOverstockView(state.report);}
  }
  function comparisonItem(it) {
    const row=state.comparison?.get(it.excelRow);
    if(!row)return null;
    // The server compares against frozen reference checkmarks, not live properties.
    return row.matches ? {...it,salesSegment:row.currentRating} : null;
  }

  function syncProperties(save = false) {
    const snapshot = {...nomenclatureProperties};
    const revision = propertiesRevision, epoch = state.clientEpoch;
    el('propertiesStorageHint').textContent = 'Свойства: запись на диск…';
    const request = propertiesQueue.catch(() => {}).then(async () => {
      const changes = {};
      for (const [key,value] of Object.entries(snapshot)) {
        if (acknowledgedProperties[key] !== value) changes[key] = value;
      }
      const result = await apiPost('api/properties', {properties:changes,markStocks:{...markStocks},save,persist:true,removeKeys:[...retiredGlobalPropertyKeys]}, {unabortable:true});
      if (result.persisted) acknowledgedProperties = snapshot;
      return result;
    }).then(result => {
      if (result.state?.report && propertiesRevision === revision && state.clientEpoch === epoch) keepPropertyRowsStable(() => applyEnvelope(result.state));
      if (result.persisted && propertiesRevision === revision) {
        propertiesDirty = false;
        storageStatus('propertiesStorageHint',result.lastFileName || result.fileName || 'properties.json',result.savedAt);
        el('propertiesStorageHint').classList.remove('properties-save-error');
      }
      return result;
    }).catch(err => {
      el('propertiesStorageHint').textContent = `Свойства НЕ сохранены: ${err.message}. Не закрывайте программу.`;
      el('propertiesStorageHint').classList.add('properties-save-error');
      propertiesDirty = true;
      throw err;
    });
    propertiesQueue = request;
    return request;
  }
  async function saveProperties(notify = true) {
    try {
      const revision = propertiesRevision;
      const res = await syncProperties(true);
      if (revision === propertiesRevision) propertiesDirty = false;
      if (notify) showToast(el('propertiesStorageHint').textContent);
      return true;
    } catch (err) {
      const message = err instanceof TypeError && /fetch|network|load failed/i.test(err.message)
        ? 'Нет связи с программой. Встроенный сервер недоступен; свойства не сохранены.'
        : err.message;
      showToast(`Ошибка сохранения свойств: ${message}`);
      return false;
    }
  }

  const el = (id) => document.getElementById(id);

  function abortActiveRequests() {
    for (const ctrl of activeControllers) {
      try { ctrl.abort(); } catch (_) {}
    }
    activeControllers.clear();
  }

  function stockProductKey(it) {
    const sku=String(it.sku||'').trim();
    return sku ? JSON.stringify(['sku',sku]) : JSON.stringify(['name',String(it.group||'').trim(),String(it.name||'').trim()]);
  }
  function indexReportItems(rep) {
    hideWarehouseStock();
    state.stockByProduct.clear();
    state.stockSearchProducts=[];
    const products=new Map();
    state.rowMap.clear();
    if (!rep?.items) return;
    const items = rep.items;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      state.rowMap.set(it.excelRow, it);
      const product=stockProductKey(it), warehouse=it.warehouse||'';
      if(!state.stockByProduct.has(product))state.stockByProduct.set(product,new Map());
      const stocks=state.stockByProduct.get(product);
      stocks.set(warehouse,(stocks.get(warehouse)||0)+(Number(it.closingStock)||0));
      const key=JSON.stringify([product,warehouse]);
      if(!products.has(key))products.set(key,{item:it,stock:0,signature:stockNameSignature(it.name)});
      products.get(key).stock+=Number(it.closingStock)||0;
      const rawSku = String(it.sku || '');
      it._skuLC = rawSku.toLowerCase();
      it._startsWithPlus = rawSku.trimStart().startsWith('+');
      it._nameLC = String(it.name || '').toLowerCase();
      it._supNorm = it.supplier || '(Поставщик не указан)';
      if (it.isOverstock) {
        it._ovSearchLC = `${it.name || ''} ${rawSku} ${it.group || ''} ${it.supplier || ''} ${it.warehouse || ''}`.toLowerCase();
      }
    }
    state.stockSearchProducts=[...products.values()];
  }

  // Б82: тихий коммит количества (pushOverrideToServer, silent) заменяет
  // state.report и rowMap НОВЫМИ объектами, а state.filteredItems продолжает
  // ссылаться на объекты прежнего отчёта. Без синхронизации строка,
  // перерисованная после прокрутки туда-обратно, показывала старое (пустое)
  // значение, хотя на сервере заказ уже сохранён (в предпросмотре виден).
  function syncFilteredItemsFromReport() {
    if (!state.filteredItems.length || !state.rowMap.size) return;
    for (const entry of state.filteredItems) {
      const fresh = state.rowMap.get(entry.excelRow);
      if (!fresh || fresh === entry) continue;
      entry.finalOrderQty = fresh.finalOrderQty;
      entry.manualOverride = fresh.manualOverride;
      entry.orderCost = fresh.orderCost;
    }
  }

    function orderScope() {
      if (!state.report || state.activeTab!=='table' || state.comparison) throw new Error('Откройте обычную ведомость и выберите поставщика и склад');
      let suppliers=new Set(state.report.items.map(it=>normalizeSupName(it.supplier)));
      const supplier=el('fltSupplier')?.value;
      if(supplier) suppliers=new Set([...suppliers].filter(s=>s===supplier));
      if(Object.hasOwn(state.colFilters,'supplier'))suppliers=new Set([...suppliers].filter(s=>state.colFilters.supplier.includes(s)));
      if(!suppliers.size || (suppliers.size>1 && !Object.hasOwn(state.colFilters,'supplier') && !supplier))throw new Error('Выберите поставщиков и один склад в фильтрах ведомости');
      // Сначала смотрим, где выбранные поставщики реально водятся: если все они
      // только на одном складе — он однозначен, и фильтр складов не обязан ему
      // соответствовать. Раньше автозаказ требовал «ровно один отмеченный склад»
      // даже когда склад поставщика очевиден, и у поставщика с единственным
      // складом отказывался работать при любом другом/множественном фильтре.
      const supWarehouses=new Set(state.report.items.filter(it=>suppliers.has(normalizeSupName(it.supplier))).map(it=>it.warehouse||''));
      if(supWarehouses.size===1){
        const selected=[...suppliers].sort();
        const warehouse=[...supWarehouses][0];
        return selected.length===1 ? {warehouse,supplier:selected[0]} : {warehouse,suppliers:selected};
      }
      const selectedWarehouses=activeWarehouseSet();
      if(selectedWarehouses && selectedWarehouses.size!==1)throw new Error('Выберите один склад в фильтрах ведомости');
      const warehouses=new Set(state.report.items.filter(it=>suppliers.has(normalizeSupName(it.supplier)) && (!selectedWarehouses || selectedWarehouses.has(it.warehouse||''))).map(it=>it.warehouse||''));
      if(warehouses.size!==1)throw new Error('Выберите поставщиков и один склад в фильтрах ведомости');
      const selected=[...suppliers].sort();
      return selected.length===1 ? {warehouse:[...warehouses][0],supplier:selected[0]} : {warehouse:[...warehouses][0],suppliers:selected};
    }
  function scopeSuppliers(scope){return scope.suppliers || [scope.supplier];}
  function orderScopeKeys(scope){return scopeSuppliers(scope).map(supplier=>JSON.stringify([supplier,scope.warehouse]));}
  function scopeItems(scope){return (state.report?.items||[]).filter(it=>(it.warehouse||'')===scope.warehouse && scopeSuppliers(scope).includes(normalizeSupName(it.supplier)));}
  // «Подсветить заказ» — свободный скоуп: допускает несколько поставщиков и несколько складов.
  // Пустой фильтр означает «все поставщики / все склады»; действие только подсвечивает строки.
  function highlightScope() {
    if (!state.report || state.activeTab!=='table' || state.comparison) throw new Error('Откройте обычную ведомость и выберите поставщика и склад');
    const supplier=el('fltSupplier')?.value;
    const suppliers=supplier ? new Set([supplier]) : (Object.hasOwn(state.colFilters,'supplier') ? new Set(state.colFilters.supplier) : null);
    return {suppliers,warehouses:activeWarehouseSet()};
  }
  function highlightMatches(it,suppliers,warehouses){
    return (!suppliers || suppliers.has(normalizeSupName(it.supplier))) && (!warehouses || warehouses.has(it.warehouse||''));
  }
  function renderOrderActionButtons(){
    // Батч-55: кнопка «Сделать автозаказ» убрана из плашки; здесь только подсветка.
    let highlighted=false;
    if (state.highlightedOrderRows.size) {
      try {
        const scope=highlightScope();
        for (const it of state.report.items || []) {
          if (state.highlightedOrderRows.has(it.excelRow) && highlightMatches(it,scope.suppliers,scope.warehouses)) {
            highlighted=true;
            break;
          }
        }
      } catch (_) {}
    }
    const button=el('btnHighlightOrder');if(button){button.setAttribute('aria-pressed',String(highlighted));button.classList.toggle('btn-active-toggle',highlighted);}
  }

  function normalizeSupName(raw) {
    const s = String(raw ?? '').trim();
    return s || '(Поставщик не указан)';
  }

  function isSupplierChecked(rawSup) {
    return state.checkedSuppliers.has(normalizeSupName(rawSup));
  }

  function activeWarehouseSet() {
    if(state.activeTab==='overstock') {
      const warehouse=el('ovFltWarehouse')?.value || '';
      return warehouse ? new Set([warehouse]) : null;
    }
    let selected=state.msFilters.warehouse.size ? new Set(state.msFilters.warehouse) : null;
    if(Object.hasOwn(state.colFilters,'warehouse')){
      const excel=new Set(state.colFilters.warehouse);
      selected=selected ? new Set([...selected].filter(w=>excel.has(w))) : excel;
    }
    return selected;
  }
  function warehouseIsActive(warehouse){const selected=activeWarehouseSet();return selected===null || selected.has(warehouse||'');}

  function syncSelectedSuppliersToServer() {
    return apiPost('api/selected-suppliers', {
      suppliers: [...state.checkedSuppliers],
    }).catch(() => {});
  }

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('ru-RU');
  }
  // Остаток: целые показываем как целые, дробные (встречаются в ведомостях 1С,
  // напр. 0,25 кг / 4,52 м) — с двумя знаками, чтобы значение не «врало» округлением.
  function fmtStock(n) {
    const v = Number(n) || 0;
    return Number.isInteger(v) ? v.toLocaleString('ru-RU') : v.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function parseQtyInput(raw) {
    const digits = String(raw ?? '').replace(/[^\d]/g, '');
    return Math.max(0, Math.round(Number(digits) || 0));
  }

  // Что показывать в ячейке «Заказ»: текстовая пометка (любой нечисловой ввод),
  // «преброс» для строк-трансферов, отформатированное число или пусто.
  function textQtyDisplay(it) {
    const row = it.excelRow;
    const text = state.orderTextOverrides?.get(row);
    if (text !== undefined) return esc(text);
    if (state.orderTransferRows.has(row)) return 'преброс';
    const pending = state.pendingOverrides.get(row);
    const eq = pending === undefined ? (Number(it.finalOrderQty) || 0) : pending;
    return eq === 0 ? '' : fmtInt(eq);
  }

  // Журнал заявок: кружочек с птичкой (прибыло) или цифрой (сколько раз заказывали, не пришло)
  function renderJournalCell(it) {
    const row = it.excelRow;
    let je = state.orderJournal?.get(row);
    if (!je && state.orderJournalByKey) {
      const key = it.sku + '|' + (it.warehouse || '');
      je = state.orderJournalByKey.get(key);
    }
    if (!je) return '';
    if (je.status === 'arrived' || je.arrivedCount > 0) {
      return `<span class="journal-indicator arrived" title="Заказ прибыл на склад (${je.arrivedCount} раз)">✓</span>`;
    }
    if (je.orderCount > 0) {
      return `<span class="journal-indicator pending" title="Заказывали ${je.orderCount} раз, не пришло">${je.orderCount}</span>`;
    }
    return '';
  }

  // Применить журнал заявок из конверта состояния сервера к клиентскому state
  function applyEnvelopeToJournal(s) {
    const ui = (s.state && s.state.uiState) || {};
    if (ui.orderJournal && typeof ui.orderJournal === 'object') {
      const mj = new Map();
      for (const [row, entry] of Object.entries(ui.orderJournal)) {
        mj.set(Number(row), entry);
      }
      const byKey = new Map();
      for (const [row, entry] of mj) {
        if (entry && entry.sku) {
          const k = entry.sku + '|' + (entry.warehouse || '');
          byKey.set(k, entry);
        }
      }
      s.orderJournal = mj;
      s.orderJournalByKey = byKey;
    }
  }

  function calcLineSum(qty, price) {
    const q = Math.max(0, Math.round(Number(qty) || 0));
    const p = Math.round((Number(price) || 0) * 100) / 100;
    return Math.round(q * p * 100) / 100;
  }

  const MS_META = {
    warehouse: { labelId: 'lblMsWarehouse', listId: 'listMsWarehouse', menuId: 'menuMsWarehouse', defaultText: 'Все склады', prefix: 'Склады' },
    group: { labelId: 'lblMsGroup', listId: 'listMsGroup', menuId: 'menuMsGroup', defaultText: 'Все группы', prefix: 'Группы' },
    sku: { labelId: 'lblMsSku', listId: 'listMsSku', menuId: 'menuMsSku', defaultText: 'Артикул', prefix: 'Артикул' },
    nomenclature: { labelId: 'lblMsNomenclature', listId: 'listMsNomenclature', menuId: 'menuMsNomenclature', defaultText: 'Номенклатура', prefix: 'Номенклатура' },
    plus: { labelId: 'lblMsPlus', listId: 'listMsPlus', menuId: 'menuMsPlus', defaultText: '+', prefix: '+' },
    rating: { labelId: 'lblMsRating', listId: 'listMsRating', menuId: 'menuMsRating', defaultText: 'Рейтинг: Все', prefix: 'Рейтинг' },
    status: { labelId: 'lblMsStatus', listId: 'listMsStatus', menuId: 'menuMsStatus', defaultText: 'Показать все строки', prefix: 'Строки' },
  };

  function clearAllMultiSelectFilters() {
    state.colFilters = {};
    Object.values(state.msFilters).forEach((s) => s.clear());
    document.querySelectorAll('[data-ms-search]').forEach((inp) => { inp.value = ''; });
    if (el('fltWarehouse')) el('fltWarehouse').value = '';
    if (el('fltGroup')) el('fltGroup').value = '';
    if (el('fltABCXYZ')) el('fltABCXYZ').value = '';
    if (el('fltStatus')) el('fltStatus').value = 'all';
  }

  function hasActiveTableFilter() {
    return Boolean(
      Object.keys(state.colFilters).length > 0 ||
      state.sales12Only || state.unmarkedOnly ||
      el('inpSearch')?.value.trim() ||
      el('fltSupplier')?.value ||
      state.msFilters.warehouse.size > 0 ||
      state.msFilters.group.size > 0 ||
      state.msFilters.sku.size > 0 ||
      state.msFilters.nomenclature.size > 0 ||
      (state.msFilters.plus.size > 0 && state.msFilters.plus.size < 2) ||
      state.msFilters.rating.size > 0 ||
      state.msFilters.status.size > 0
    );
  }

  function recomputeReportSummaries(rep) {
    if (!rep?.items) return;
    let orderItemsCount = 0;
    let totalOrderUnits = 0;
    let totalOrderCost = 0;
    let totalRetailValue = 0;

    const whMap = new Map();
    for (const prevW of rep.warehouses || []) {
      whMap.set(prevW.warehouse, {
        ...prevW,
        totalItems: 0,
        orderItems: 0,
        zeroStockItems: 0,
        totalOrderQty: 0,
        totalOrderCost: 0,
        totalRetailVal: 0,
        overstockItems: 0,
        overstockCost: 0,
      });
    }
    const supMap = new Map();
    const grpOrderItems = new Map();
    const grpOrderUnits = new Map();
    const grpOrderCost = new Map();

    for (const it of rep.items) {
      const qty = Math.max(0, Math.round(Number(it.finalOrderQty) || 0));
      const lineCost = calcLineSum(qty, it.purchasePrice);
      const unitRetail = Math.round((Number(it.retailPrice) || 0) * 100) / 100;
      const lineRetail = unitRetail > 0
        ? Math.round(qty * unitRetail * 100) / 100
        : (it.finalOrderQty > 0 && it.orderRetailValue > 0
          ? Math.round((it.orderRetailValue / it.finalOrderQty) * qty * 100) / 100
          : 0);

      it.finalOrderQty = qty;
      supplierSumsDirty = true;
      it.orderCost = lineCost;
      it.orderRetailValue = lineRetail;

      if (qty > 0) {
        orderItemsCount += 1;
        totalOrderUnits += qty;
        totalOrderCost += lineCost;
        totalRetailValue += lineRetail;
        grpOrderItems.set(it.group, (grpOrderItems.get(it.group) || 0) + 1);
        grpOrderUnits.set(it.group, (grpOrderUnits.get(it.group) || 0) + qty);
        grpOrderCost.set(it.group, (grpOrderCost.get(it.group) || 0) + lineCost);
      }

      const whName = it.warehouse || '';
      let ws = whMap.get(whName);
      if (!ws) {
        ws = {
          warehouse: whName,
          totalItems: 0,
          orderItems: 0,
          zeroStockItems: 0,
          totalOrderQty: 0,
          totalOrderCost: 0,
          totalRetailVal: 0,
          overstockItems: 0,
          overstockCost: 0,
        };
        whMap.set(whName, ws);
      }
      ws.totalItems += 1;
      if (it.closingStock <= 0) ws.zeroStockItems += 1;
      if (it.isOverstock) {
        ws.overstockItems += 1;
        ws.overstockCost += Number(it.overstockValue) || 0;
      }
      if (qty > 0) {
        ws.orderItems += 1;
        ws.totalOrderQty += qty;
        ws.totalOrderCost += lineCost;
        ws.totalRetailVal += lineRetail;
      }

      const supName = it.supplier || '(Поставщик не указан)';
      const supKey = `${whName}\x00${supName}`;
      let ss = supMap.get(supKey);
      if (!ss) {
        ss = {
          warehouse: whName,
          supplier: supName,
          totalItems: 0,
          orderItems: 0,
          totalOrderQty: 0,
          totalOrderCost: 0,
          totalRetailVal: 0,
          shareOfBudget: 0,
          belowMinOrder: false,
        };
        supMap.set(supKey, ss);
      }
      ss.totalItems += 1;
      if (qty > 0) {
        ss.orderItems += 1;
        ss.totalOrderQty += qty;
        ss.totalOrderCost += lineCost;
        ss.totalRetailVal += lineRetail;
      }
    }

    rep.orderItemsCount = orderItemsCount;
    rep.totalOrderUnits = totalOrderUnits;
    rep.totalOrderCost = Math.round(totalOrderCost * 100) / 100;
    rep.totalRetailValue = Math.round(totalRetailValue * 100) / 100;

    rep.warehouses = [...whMap.values()]
      .map((ws) => ({
        ...ws,
        totalOrderCost: Math.round(ws.totalOrderCost * 100) / 100,
        totalRetailVal: Math.round(ws.totalRetailVal * 100) / 100,
        overstockCost: Math.round(ws.overstockCost * 100) / 100,
      }))
      .sort((a, b) => ruCollator.compare(a.warehouse, b.warehouse));

    const minSupOrder = Number(rep.params?.minSupplierOrder) || 0;
    rep.suppliers = [...supMap.values()]
      .map((ss) => {
        const cost = Math.round(ss.totalOrderCost * 100) / 100;
        return {
          ...ss,
          totalOrderCost: cost,
          totalRetailVal: Math.round(ss.totalRetailVal * 100) / 100,
          shareOfBudget: rep.totalOrderCost > 0 ? Math.round((cost / rep.totalOrderCost) * 10000) / 100 : 0,
          belowMinOrder: ss.orderItems > 0 && minSupOrder > 0 && cost < minSupOrder,
        };
      })
      .sort((a, b) => {
        if (Math.abs(a.totalOrderCost - b.totalOrderCost) > 1e-6) return b.totalOrderCost - a.totalOrderCost;
        if (a.warehouse !== b.warehouse) return ruCollator.compare(a.warehouse, b.warehouse);
        return ruCollator.compare(a.supplier, b.supplier);
      });

    if (Array.isArray(rep.groups)) {
      for (const g of rep.groups) {
        g.orderItemCount = grpOrderItems.get(g.group) || 0;
        g.totalUnits = grpOrderUnits.get(g.group) || 0;
        g.totalCost = Math.round((grpOrderCost.get(g.group) || 0) * 100) / 100;
      }
    }
  }

  function fmtMoney(n) {
    return (Number(n) || 0).toLocaleString('ru-RU', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function fmtRetail(it) {
    if (it.retailPrice > 0 || (it.retailRaw && it.retailRaw.trim() !== '')) {
      return fmtMoney(it.retailPrice);
    }
    return '';
  }

  function fmtNum(n, d = 2) {
    return (Number(n) || 0).toLocaleString('ru-RU', {
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    });
  }

  function esc(str) {
    const s = String(str ?? '');
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanFilenamePart(raw) {
    const s = String(raw ?? '').trim();
    let out = '';
    let openQuote = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') {
        if (openQuote) {
          if (i > 0 && s[i - 1] !== ' ') out += ' ';
          out += '«';
        } else {
          out += '»';
        }
        openQuote = !openQuote;
      } else {
        out += ch;
      }
    }
    return out
      .replace(/[\/\\]/g, '_')
      .replace(/:/g, '-')
      .replace(/[*?<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatOrderFileName(warehouse, supplier) {
    const wh = cleanFilenamePart(warehouse) || 'Все склады';
    const sup = cleanFilenamePart(supplier) || 'Поставщик не указан';
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = String(now.getFullYear());
    return `${wh}, ${sup}, ${dd}.${mm}.${yyyy}.xlsx`;
  }

  // Батч-55: всплывающие сообщения на чёрном фоне убраны по требованию
  // пользователя. Текст по-прежнему пишется в скрытый #toast (статус для
  // тестов/диагностики), но плашка на экране не показывается.
  function showToast(msg) {
    const t = el('toast');
    if (t) t.textContent = msg;
  }

  async function apiGet(path) {
    const ctrl = new AbortController();
    activeControllers.add(ctrl);
    try {
      const res = await fetch(path, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Ошибка HTTP ${res.status}`);
      return data;
    } finally {
      activeControllers.delete(ctrl);
    }
  }

  async function apiPost(path, body, opts = {}) {
    historyRequests++;updateActionHistoryButtons();
    const ctrl = new AbortController();
    if (!opts.unabortable) activeControllers.add(ctrl);
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Ошибка HTTP ${res.status}`);
      return data;
    } finally {
      activeControllers.delete(ctrl);
      historyRequests--;scheduleActionHistory();
    }
  }

  function resetTableColumnWidths(table) {
    if (!table) return;
    table.classList.remove('table-manual-cols');
    table.style.width = '';
    table.querySelector('colgroup')?.remove();
    table.querySelectorAll('thead th').forEach((h) => { h.style.width = ''; });
  }

  function readTableColumnWidths(table) {
    if (!table || !table.classList.contains('table-manual-cols')) return null;
    const cols = [...table.querySelectorAll(':scope > colgroup > col')];
    if (cols.length === 0) return null;
    const widths = cols.map((c) => c.style.width.endsWith('%') ? Math.round(parseFloat(c.style.width) * table.getBoundingClientRect().width / 100) : parseInt(c.style.width, 10)).filter((n) => Number.isFinite(n) && n > 0);
    return widths.length === cols.length ? widths : null;
  }

  // Нормализуем также ширины из старых ведомостей: ни один colgroup не расширяет таблицу.
  function fitTableToViewport(table) {
    const cols = [...table.querySelectorAll(':scope > colgroup > col')];
    // Уже нормированный (все в процентах) colgroup не пересчитывается: parseFloat
    // не отличает '%' от 'px', и повторный прогон искажал бы пропорции столбцов.
    if (cols.length && cols.every(col => col.style.width.endsWith('%'))) {
      table.querySelectorAll('thead th').forEach(th => { th.style.width = ''; });
      table.style.width = '100%';
      return;
    }
    // Единицы ширин фиксируем ДО нормировки: pxBase — ПИКСЕЛЬНЫЙ эталон (из него
    // считается ширина возвращающегося столбца «+»), записываем его ТОЛЬКО если
    // ширины действительно были в px. Раньше сюда безусловно попадали проценты
    // как пиксели (≈5.9 вместо ≈80), эталон портился, и столбец «+» возвращался
    // шириной ~24% вместо ~2,4%, расталкивая соседние колонки («разъезд» от
    // кнопки «Актуально» в обе стороны).
    const rawWidths = cols.map(col => col.style.width);
    const widths = cols.map(col => parseFloat(col.style.width) || 1);
    const total = widths.reduce((sum, width) => sum + width, 0);
    cols.forEach((col, idx) => { col.style.width = `${widths[idx] * 100 / total}%`; });
    if (rawWidths.every(v => v === '' || v.endsWith('px'))) {
      try { table.dataset.pxBase = JSON.stringify(widths); } catch (_) {}
    }
    table.querySelectorAll('thead th').forEach(th => { th.style.width = ''; });
    table.style.width = '100%';
  }

  // Батч-34: столбец «+» (пометка для выгрузки «Старьё») перенесён первым и
  // отображается всегда — механизм добавления/удаления колонки (syncPlusColumn,
  // класс show-plus-col) удалён вместе с классом проблем раскладки. Раскладка
  // при первом показе строится по фактическим ширинам заголовков (как раньше
  // делал syncPlusColumn для «живой» вставки «+»).
  function ensureItemsColgroup(table) {
    if (!table || table.id!=='itemsTable') return;
    if (table.querySelector(':scope > colgroup')) return;
    const allThs=[...table.querySelectorAll('thead tr th')];
    const widths=allThs.map(th=>parseFloat(th.style.width)||Math.round(th.getBoundingClientRect().width)||0);
    if(!widths.some(w=>w>0))return;
    const colgroup=document.createElement('colgroup');
    widths.forEach((w)=>{
      const col=document.createElement('col');
      if(w>0)col.style.width=`${w}px`;
      colgroup.appendChild(col);
    });
    table.insertBefore(colgroup,table.firstChild);
    table.classList.add('table-manual-cols');
    fitTableToViewport(table);
  }

  function applyTableColumnWidths(table, widths) {
    if (!table || !Array.isArray(widths) || widths.length === 0) return;
    const headRow = table.querySelector('thead tr');
    if (!headRow) return;
    const allThs = [...headRow.querySelectorAll('th')];
    // Считаем целевые столбцы ДО удаления colgroup: при несоответствии длины ширин
    // существующая раскладка сохраняется, таблица не остаётся без colgroup.
    const targetThs = allThs;
    if (targetThs.length !== widths.length) return;
    table.querySelector(':scope > colgroup')?.remove();
    const colgroup = document.createElement('colgroup');
    widths.forEach((w, idx) => {
      const col = document.createElement('col');
      col.style.width = `${w}px`;
      colgroup.appendChild(col);
      targetThs[idx].style.width = `${w}px`;
    });
    table.insertBefore(colgroup, table.firstChild);
    table.classList.add('table-manual-cols');
    fitTableToViewport(table);
  }

  // Б77: «Сохранить поля» — ширины столбцов всех таблиц одним нажатием.
  const FIELD_TABLE_IDS = ['itemsTable', 'suppliersTable', 'overstockTable', 'orderPreviewTable'];
  const COLUMN_WIDTHS_KEY = 'ostatki.savedColumnWidths.v1';
  let savedColumnWidths = {};
  let legacyWidthMigrationDone = false;
  function restoreSavedFields() {
    try {
      const saved = savedColumnWidths;
      // Батч-34: «+» теперь первая колонка и всегда в сохранённых ширинах.
      // Маркер __plusFirst есть только у новых сохранений; старые форматы:
      //   count-1 — массив вовсе без «+» (зелёный режим): вставляем первым с шириной «№»;
      //   count   — «+» стоял шестой (старьё-режим / старая миграция «Запаса»): переносим вперёд;
      //   count+1 — наследие «Запаса» (слот 6 «Запас», слот 7 «+»): плюс первым, без «Запаса».
      if (!saved.__plusFirst) {
        const count = el('itemsTable')?.querySelector('thead tr')?.querySelectorAll('th').length || 0;
        const itemsWidths = saved.itemsTable;
        if (count && Array.isArray(itemsWidths) && itemsWidths.every(n => Number.isFinite(n) && n > 0)) {
          if (itemsWidths.length === count - 1) {
            saved.itemsTable = [itemsWidths[0], ...itemsWidths];
          } else if (itemsWidths.length === count) {
            saved.itemsTable = [itemsWidths[6], ...itemsWidths.slice(0, 6), ...itemsWidths.slice(7)];
          } else if (itemsWidths.length === count + 1) {
            saved.itemsTable = [itemsWidths[7], ...itemsWidths.slice(0, 6), ...itemsWidths.slice(8)];
          }
        }
        saved.__plusFirst = true;
        if (!legacyWidthMigrationDone) {
          legacyWidthMigrationDone = true;
          apiPost('api/column-widths', {widths:saved}).catch(() => {});
        }
      }
      for (const id of FIELD_TABLE_IDS) {
        const widths = saved[id];
        // Живую раскладку itemsTable не перезаписываем: сохранённые ширины применяются
        // только при её отсутствии (первая загрузка/сброс), иначе ответы сервера
        // возвращали бы старые ширины поверх текущних.
        if (id==='itemsTable' && el(id)?.querySelector(':scope > colgroup')) continue;
        if (Array.isArray(widths) && widths.every(n => Number.isFinite(n) && n > 0)) applyTableColumnWidths(el(id), widths);
      }
    } catch (_) { /* Отсутствие настроек не мешает загрузке ведомости. */ }
  }
    // Б84: «Сохранить настройки» — одним нажатием сохраняется абсолютно всё,
    // что настраивается вручную: ширины полей всех таблиц, почта и адреса
    // копий, параметры «Конфигурации» (запас, горизонт и т.д.), папки сохранения,
    // журнал заявок, отметки.
    async function saveFields() {
      const failed = [];
      try {
        // Ширины всех таблиц: главная, «Заказ», «Неликвиды» и предпросмотр заказа.
        const saved = {...savedColumnWidths};
        for (const id of FIELD_TABLE_IDS) {
          const table = el(id);
          if (!table) continue;
          let widths = readTableColumnWidths(table);
          if (!widths || !widths.length) {
            const cols = [...table.querySelectorAll(':scope > colgroup > col')];
            widths = cols.length ? cols.map(col => parseFloat(col.style.width)) : [...table.querySelectorAll('thead tr:first-child th')].map(th => th.getBoundingClientRect().width);
          }
          if (widths && widths.length && widths.every(n => Number.isFinite(n) && n > 0)) saved[id] = widths;
        }
        saved.__plusFirst = true;
        await apiPost('api/column-widths', {widths:saved});
        savedColumnWidths = saved;
        if (Array.isArray(saved.overstockTable)) state.ovColWidths = [...saved.overstockTable];
        try { localStorage.setItem(COLUMN_WIDTHS_KEY, JSON.stringify(saved)); } catch (_) {}
        state.hasUnsavedChanges = true;
      } catch (err) { failed.push('поля таблиц'); }

      // Всё остальное — одним запросом save-all: параметры конфигурации, почта,
      // папки сохранения и данные журнала заявок.
      try {
        const mail = state.mailSettings || {};
        const journalObj = {};
        if (state.orderJournal) {
          for (const [row, entry] of state.orderJournal) journalObj[row] = entry;
        }
        await apiPost('api/settings/save-all', {
          params: state.report?.params || null,
          mail: {
            host: mail.host || '', port: mail.port || 0, username: mail.username || '',
            password: mail.password || '', from: mail.from || '', useTLS: mail.useTLS || false,
            copy1: mail.copy1 || '', copy2: mail.copy2 || ''
          },
          workbookDir: state.saveWorkbookDir || '',
          etalonDir: state.saveEtalonDir || '',
          journalDir: state.saveJournalDir || '',
          orderJournal: journalObj
        }, {unabortable:true});
      } catch (err) { failed.push('почту, параметры, пути и журнал'); }

      // Ручные отметки «+» и свойства номенклатуры.
      try { await syncProperties(); } catch (err) { failed.push('отметки'); }

      if (failed.length) showToast(`Настройки сохранены не полностью (не удалось: ${failed.join(', ')})`);
      else showToast('Настройки сохранены: поля таблиц, почта, параметры «Конфигурации», пути, журнал');
    }

  function switchTabUI(tabName) {
    const nextTab = ['table', 'suppliers', 'overstock', 'charts', 'analytics'].includes(tabName) ? tabName : 'table';
    state.activeTab = nextTab;
    if(nextTab === 'charts') window.SalesCharts?.update(state.report);
    if(nextTab === 'analytics') window.SalesCharts?.renderAnalytics?.();
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === nextTab));
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `view-${nextTab}`));
    if (nextTab === 'table') requestAnimationFrame(() => { snapTableViewportToRows(); syncTableOrderScrollbar(); });
    if(nextTab==='suppliers' && state.pendingSuppliersRender && state.report){state.pendingSuppliersRender=false;renderSuppliersView(state.report);}
  }

  function collectPendingOverridesSnapshot() {
    const out = {};
    for (const [rNum, qty] of state.pendingOverrides.entries()) {
      out[rNum] = qty;
    }
    const activeInp = document.activeElement?.matches?.('input[data-qty-row]') ? document.activeElement : null;
    if (activeInp && activeInp.dataset.dirty === '1') {
      const rNum = Number(activeInp.dataset.qtyRow);
      if (rNum > 0) {
        out[rNum] = parseQtyInput(activeInp.value);
      }
    }
    return out;
  }

  function collectUIState() {
    const whArr = [...state.msFilters.warehouse];
    const grpArr = [...state.msFilters.group];
    const skuArr = [...state.msFilters.sku];
    const nomArr = [...state.msFilters.nomenclature];
    const plusArr = [...state.msFilters.plus];
    const ratArr = [...state.msFilters.rating];
    const stArr = [...state.msFilters.status];
    return {
      stockSimilarityPercent: state.stockSimilarityPercent,
      stockSearchMode: state.stockSearchMode,
      stockHintsDisabled: state.stockHintsDisabled,
      filledOrderScopes: [...state.filledOrderScopes],
      autoFilledQuantities: {...state.autoFilledQuantities},
      orderTransferRows: [...state.orderTransferRows],
      orderJournal: Object.fromEntries(state.orderJournal),
      extendedOrderSuppliers: [...state.extendedOrderSuppliers],
      highlightedOrderRows: [...state.highlightedOrderRows],
      colFilters: state.colFilters,
      staryoMode: Boolean(state.staryoMode),
      staryoRows: [...state.staryoRows].sort((a, b) => a - b),
      sourceFileName: state.report?.fileName || '',
      activeTab: state.activeTab || 'table',
      activePreset: document.querySelector('.preset-chip.active')?.dataset.preset || 'standard',
      paramsExpanded: !el('paramsBody')?.classList.contains('hidden'),
      selectedExcelRow: state.selectedExcelRow,
      sortKey: state.sortKey || 'finalOrderQty',
      sortDir: state.sortDir || 'desc',
      fltWarehouse: whArr.join(' + '),
      fltGroup: grpArr[0] || '',
      fltSupplier: el('fltSupplier')?.value || '',
      fltSupplierSearch: el('inpSupplierFilter')?.value || '',
      fltRating: ratArr[0] || '',
      fltStatus: stArr[0] || 'all',
      fltWarehouses: whArr,
      fltGroups: grpArr,
      fltSkus: skuArr,
      fltNomenclatures: nomArr,
      fltPlus: plusArr,
      fltRatings: ratArr,
      fltStatuses: stArr,
      searchSku: '',
      searchName: el('inpSearch')?.value || '',
      ovFltWarehouse: el('ovFltWarehouse')?.value || '',
      ovFltName: el('ovFltName')?.value || '',
      ovFltRating: el('ovFltRating')?.value || '',
      ovFltSupplier: el('ovFltSupplier')?.value || '',
      ovSearch: el('ovInpSearch')?.value || '',
      ovSortKey: state.ovSortKey || 'overstockValue',
      ovSortDir: state.ovSortDir || 'desc',
      overstockLimit: state.overstockLimit ?? 500,
      tableColWidths: readTableColumnWidths(el('itemsTable')),
      suppliersColWidths: readTableColumnWidths(el('suppliersTable')),
      ovColWidths: Array.isArray(state.ovColWidths) ? [...state.ovColWidths] : null,
      scrollY: Math.round(el('tableScrollContainer').scrollTop || 0),
    };
  }

  function resetUIToEmptyDatabase() {
    exitComparison();
    hideRatingChartPopover();
    captureNomenclatureRecords();
    hideWarehouseStock();
    state.stockByProduct.clear();
    state.stockSearchProducts=[];
    state.report = null;
    state.overstockExportRows = [];
    window.SalesCharts?.update(null);
    state.rowMap.clear();
    state.canSaveInPlace = false;
    state.sourceFileName = '';
    state.savedFileName = '';
    state.lastSavedAt = '';
    state.hasUnsavedChanges = false;
    state.filteredItems = [];
    state.selectedExcelRow = null;
    state.sortKey = 'finalOrderQty';
    state.sortDir = 'desc';
    state.vStart = 0;
    state.vEnd = 0;
    state.overstockLimit = 500;
    state.ovSortKey = 'overstockValue';
    state.ovSortDir = 'desc';
    state.ovColWidths = null;
    state.pendingOverrides.clear();
    state.filledOrderScopes.clear();state.autoFilledQuantities={};
    state.highlightedOrderRows.clear();
    state.orderTransferRows.clear();
    state.checkedSuppliers.clear();
    state.extendedOrderSuppliers.clear();
    clearAllMultiSelectFilters();
    Object.keys(state.msOptions).forEach((k) => { state.msOptions[k] = []; });
    state.staryoRows.clear();
    state.staryoMode = !state.unmarkedOnly;
    state.sales12Only = true; state.unmarkedOnly = true; syncPropertyFilters();

    state.lastLoadedFile = null;

    if (el('itemsTable')) {
      resetTableColumnWidths(el('itemsTable'));
    }
    if (el('suppliersTable')) {
      resetTableColumnWidths(el('suppliersTable'));
    }
    if (el('staryoExportRows')) el('staryoExportRows').value = '';
    if (el('fileInput')) el('fileInput').value = '';
    if (el('savedDbFileInput')) el('savedDbFileInput').value = '';
    if (el('btnSaveInPlace')) el('btnSaveInPlace').classList.add('hidden');
    if (el('inpSearch')) el('inpSearch').value = '';
    if (el('ddSearchNameMenu')) el('ddSearchNameMenu').classList.add('hidden');
    if (el('inpSupplierFilter')) el('inpSupplierFilter').value = '';
    if (el('fltABCXYZ')) el('fltABCXYZ').value = '';
    if (el('fltStatus')) el('fltStatus').value = 'all';
    if (el('fltWarehouse')) el('fltWarehouse').innerHTML = '<option value="">Все склады</option>';
    if (el('fltGroup')) el('fltGroup').innerHTML = '<option value="">Все группы</option>';
    if (el('fltSupplier')) el('fltSupplier').innerHTML = '<option value="">Все поставщики</option>';
    if (el('supplierDropdownLabel')) el('supplierDropdownLabel').textContent = 'Все поставщики';
    if (el('supplierDropdownList')) el('supplierDropdownList').innerHTML = '';
    if (el('supplierDropdownMenu')) el('supplierDropdownMenu').classList.add('hidden');
    syncMultiSelectLabels();
    closeAllMultiSelectMenus();
    if (el('ovFltWarehouse')) el('ovFltWarehouse').innerHTML = '<option value="">Все склады</option>';
    if (el('ovFltName')) el('ovFltName').innerHTML = '<option value="">Вся номенклатура</option>';
    if (el('ovFltRating')) el('ovFltRating').value = '';
    if (el('ovFltSupplier')) el('ovFltSupplier').innerHTML = '<option value="">Все поставщики</option>';
    if (el('ovInpSearch')) el('ovInpSearch').value = '';
    if (el('btnResetOverstockFilters')) el('btnResetOverstockFilters').classList.add('hidden');
    switchTabUI('table');

    renderSafetyStatus();
    if (el('fileMetaLine')) el('fileMetaLine').textContent = 'Ведомость очищена • Нажмите «Загрузить новую ведомость» или «Загрузить сохраненную ведомость»';
    if (el('kpiOrderCost')) el('kpiOrderCost').textContent = '0,00 руб.';
    renderCurrentSupplier();
    if (el('cntTabTable')) el('cntTabTable').textContent = '0';
    if (el('cntTabSuppliers')) el('cntTabSuppliers').textContent = '0';
    if (el('cntTabOverstock')) el('cntTabOverstock').textContent = '0';
    if (el('paginationInfo')) el('paginationInfo').textContent = 'Ведомость очищена (0 строк)';
    if (el('tableBody')) {
      el('tableBody').innerHTML = '<tr><td colspan="16" style="text-align:center;padding:32px;color:var(--text-muted)">Ведомость данных очищена — нажмите «Загрузить новую ведомость», «Загрузить сохраненную ведомость» или перетащите файл Ведомости</td></tr>';
    }
    if (el('tableFoot')) el('tableFoot').innerHTML = '';
    if (el('warehousesContainer')) el('warehousesContainer').innerHTML = '';
    if (el('suppliersBody')) {
      el('suppliersBody').innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-muted)">Ведомость данных очищена</td></tr>';
    }
    if (el('suppliersFoot')) el('suppliersFoot').innerHTML = '';
    if (el('overstockContainer')) {
      el('overstockContainer').innerHTML = '<p class="muted" style="margin:0;padding:12px 0">Ведомость данных очищена — загрузите файл Ведомости (.xlsx) для анализа неликвидов.</p>';
    }
    el('tableScrollContainer').scrollTop = 0;
  }

  function applyEnvelope(env, opts = {}) {
    if(env.historyWorkbookId!==undefined && state.historyWorkbookId!==env.historyWorkbookId){state.historyWorkbookId=env.historyWorkbookId;resetActionHistory();}
 captureNomenclatureRecords();
    if (!env) return;
    if(opts.freshNewDb || opts.restoreSaved || !env.report || (state.report && state.report.fileName!==env.report.fileName))exitComparison();
    state.canSaveInPlace = Boolean(env.canSaveInPlace);
    state.desktopMode = Boolean(env.desktopMode);
    state.sourceFileName = env.sourceFileName || '';
    state.savedFileName = env.savedFileName || '';
    state.lastSavedAt = env.lastSavedAt || '';
    state.report = env.report || null;
    state.supplierOriginals = env.supplierOriginals || {};
    state.nameOverrides = env.nameOverrides || {};
    window.SalesCharts?.update(state.report);

    el('btnSaveInPlace')?.classList.toggle('hidden', !state.canSaveInPlace);
    if (!state.report) {
      resetUIToEmptyDatabase();
      return;
    }

    indexReportItems(state.report);

    const shouldRestoreSaved = Boolean(opts.restoreSaved || (opts.initialBoot && env.savedFileName));

    if (opts.freshNewDb) {
      state.filledOrderScopes.clear();state.autoFilledQuantities={};
      state.highlightedOrderRows.clear();
      state.orderTransferRows.clear();
      state.lastLoadedFile = state.report.fileName;
      state.overstockLimit = 500;
      state.ovSortKey = 'overstockValue';
      state.ovSortDir = 'desc';
      state.ovColWidths = null;
      state.sortKey = 'finalOrderQty';
      state.sortDir = 'desc';
      state.staryoMode = !state.unmarkedOnly;
      state.staryoRows.clear();
      state.sales12Only = true; state.unmarkedOnly = true; syncPropertyFilters();

      state.checkedSuppliers.clear();
      clearAllMultiSelectFilters();
      state.hasUnsavedChanges = true;
      resetTableColumnWidths(el('itemsTable'));
      resetTableColumnWidths(el('suppliersTable'));
      if (el('fltSupplier')) el('fltSupplier').value = '';
      if (el('inpSupplierFilter')) el('inpSupplierFilter').value = '';
      if (el('inpSearch')) el('inpSearch').value = '';
      if (el('ddSearchNameMenu')) el('ddSearchNameMenu').classList.add('hidden');
      if (el('ovFltWarehouse')) el('ovFltWarehouse').value = '';
      if (el('ovFltName')) el('ovFltName').value = '';
      if (el('ovFltRating')) el('ovFltRating').value = '';
      if (el('ovFltSupplier')) el('ovFltSupplier').value = '';
      if (el('ovInpSearch')) el('ovInpSearch').value = '';
      switchTabUI('table');
      syncSelectedSuppliersToServer();
    } else if (shouldRestoreSaved) {
      state.filledOrderScopes.clear();state.autoFilledQuantities={};
      state.highlightedOrderRows.clear();
      state.orderTransferRows.clear();
      state.extendedOrderSuppliers.clear();
      state.lastLoadedFile = state.report.fileName;
      state.pendingOverrides.clear();
      state.checkedSuppliers = new Set((env.selectedSuppliers || []).map(normalizeSupName));
      state.hasUnsavedChanges = false;
    } else if (state.lastLoadedFile !== state.report.fileName) {
      state.filledOrderScopes.clear();state.autoFilledQuantities={};
      state.highlightedOrderRows.clear();
      state.orderTransferRows.clear();
      state.lastLoadedFile = state.report.fileName;
      state.overstockLimit = 500;
      state.checkedSuppliers.clear();
      clearAllMultiSelectFilters();
      state.staryoRows.clear();
      syncSelectedSuppliersToServer();
    }

    if (state.pendingOverrides.size > 0) {
      for (const [rNum, qty] of state.pendingOverrides.entries()) {
        const target = state.rowMap.get(rNum);
        if (target) {
          target.finalOrderQty = qty;
          target.manualOverride = qty;
          supplierSumsDirty = true;
        }
      }
    }
    recomputeReportSummaries(state.report);
    syncParamsControls(state.report);

    if (shouldRestoreSaved) {
      const ui = env.uiState || {};
      state.stockSimilarityPercent = Number.isInteger(ui.stockSimilarityPercent) ? Math.max(0,Math.min(100,ui.stockSimilarityPercent)) : 80;
      state.stockSearchMode = ui.stockSearchMode==='similar'?'similar':'other';
      state.stockHintsDisabled=Boolean(ui.stockHintsDisabled);
      state.filledOrderScopes = new Set((ui.filledOrderScopes || []).filter(s=>typeof s==='string'));
      state.autoFilledQuantities={...(ui.autoFilledQuantities||{})};
      state.orderTransferRows = new Set((ui.orderTransferRows || []).map(Number).filter(n=>state.rowMap.has(n)));
      state.highlightedOrderRows = new Set((ui.highlightedOrderRows || []).map(Number).filter(n=>state.rowMap.has(n)));
      // Восстановление журнала заявок из uiState
      if (ui.orderJournal && typeof ui.orderJournal === 'object') {
        const mj = new Map();
        for (const [row, entry] of Object.entries(ui.orderJournal)) {
          mj.set(Number(row), entry);
        }
        const byKey = new Map();
        for (const [row, entry] of mj) {
          if (entry && entry.sku) {
            const k = entry.sku + '|' + (entry.warehouse || '');
            byKey.set(k, entry);
          }
        }
        state.orderJournal = mj;
        state.orderJournalByKey = byKey;
      }
      state.staryoMode = !state.unmarkedOnly;
      // Батч-35: отметки по номерам строк восстанавливаются только для той же ведомости;
      // для другой/новой ведомости отметки возвращаются только по товару (артикул+склад).
      const uiSameFile = !ui.sourceFileName || ui.sourceFileName === state.report.fileName;
      state.staryoRows = new Set((uiSameFile ? (ui.staryoRows || []) : []).map(Number).filter((n) => n > 0));
      state.sales12Only = true; state.unmarkedOnly = true; syncPropertyFilters();

      state.selectedExcelRow = ui.selectedExcelRow ?? null;
      state.sortKey = ui.sortKey || 'finalOrderQty';
      state.sortDir = ui.sortDir || 'desc';
      state.ovSortKey = ui.ovSortKey || 'overstockValue';
      state.ovSortDir = ui.ovSortDir || 'desc';
      state.overstockLimit = ui.overstockLimit ?? 500;
      state.ovColWidths = Array.isArray(ui.ovColWidths) && ui.ovColWidths.length > 0 ? [...ui.ovColWidths] : null;

      clearAllMultiSelectFilters();
      state.colFilters = {};
      resetTableColumnWidths(el('itemsTable'));
      resetTableColumnWidths(el('suppliersTable'));

      const activePreset = ui.activePreset || 'standard';
      document.querySelectorAll('.preset-chip').forEach((c) => {
        c.classList.toggle('active', c.dataset.preset === activePreset);
      });
      const paramsBody = el('paramsBody');
      if (paramsBody) {
        paramsBodyUserManaged = false;
        syncPlanningChrome(false, false);
      }

      if (el('inpSupplierFilter')) el('inpSupplierFilter').value = '';
      if (el('fltSupplier')) el('fltSupplier').value = '';
      populateFilterDropdowns(state.report);
      if (el('fltSupplier')) el('fltSupplier').value = '';
      if (el('inpSearch')) el('inpSearch').value = '';
      populateFilterDropdowns(state.report);

      if (el('ovFltWarehouse')) el('ovFltWarehouse').value = '';
      if (el('ovFltSupplier')) el('ovFltSupplier').value = '';
      if (el('ovFltName')) el('ovFltName').value = '';
      renderOverstockView(state.report);
      if (el('ovFltWarehouse')) el('ovFltWarehouse').value = '';
      if (el('ovFltSupplier')) el('ovFltSupplier').value = '';
      renderOverstockView(state.report);
      if (el('ovFltName')) el('ovFltName').value = '';
      if (el('ovFltRating')) el('ovFltRating').value = '';
      if (el('ovInpSearch')) el('ovInpSearch').value = '';

      for (const it of state.report.items) {
        const key = propertyKey(it);
        if (!Object.hasOwn(nomenclatureProperties, key) && state.staryoRows.has(it.excelRow)) {
          nomenclatureProperties[key] = true;
          propertiesDirty = true;
          propertiesRevision += 1;
        }
      }
      applyNomenclatureProperties();
      autoUnmarkGrownStock();
      switchTabUI(ui.activeTab || 'table');
      recomputeFilteredList();
      renderKPIs(state.report);
      if (state.selectedExcelRow == null && state.filteredItems.length > 0) {
        state.selectedExcelRow = state.filteredItems[0].excelRow;
      }
      renderTable();
      renderSuppliersView(state.report);
      renderOverstockView(state.report);
      applyTableColumnWidths(el('itemsTable'), ui.tableColWidths);
      applyTableColumnWidths(el('suppliersTable'), ui.suppliersColWidths);
      restoreSavedFields();
      refreshMailSentMarks();

      const targetScroll = Number(ui.scrollY) || 0;
      requestAnimationFrame(() => {
        el('tableScrollContainer').scrollTop = targetScroll;
        if (state.filteredItems.length > VIRTUAL_THRESHOLD) {
          renderTableBodyWindow(true);
        }
      });
      return;
    }

    applyNomenclatureProperties();
    autoUnmarkGrownStock();
    populateFilterDropdowns(state.report);
    recomputeFilteredList();
    renderKPIs(state.report);

    if (state.selectedExcelRow == null && state.filteredItems.length > 0) {
      state.selectedExcelRow = state.filteredItems[0].excelRow;
    }

    renderTable();
    renderSuppliersView(state.report);
    renderOverstockView(state.report);
    restoreSavedFields();
    refreshMailSentMarks();
  }

  function syncParamsControls(rep) {
    const p = rep.params;
    state.planStartDate = p.planStartDate || '';
    el('inpHorizon').value = p.horizonDays;
    el('inpLeadTime').value = p.leadTimeDays;
    el('inpSafety').value = p.safetyStockPct;
    el('inpBudgetCap').value = p.budgetCap || 0;
    el('inpMinSupplier').value = p.minSupplierOrder ?? 50;
    el('selSeasonMode').value = p.seasonMode;
    const rw = String(p.ratingWindowMonths || 6);
    el('selRatingWindow').value = rw;
    if (el('selRatingWindow').value !== rw) el('selRatingWindow').value = '6';
    el('selPackMultiple').value = String(p.packMultiple || 1);
    el('selMinDisplay').value = String(p.minDisplayStock || 0);
    el('chkOutlierFilter').checked = Boolean(p.outlierFilter);
    el('chkCrostonZ').checked = Boolean(p.useCrostonZ);
    el('chkAdaptiveSLA').checked = Boolean(p.adaptiveSafetySLA);
    el('chkNormalizeLast').checked = Boolean(p.normalizePartialLast);
    el('chkWriteZeros').checked = Boolean(p.writeZeroValues);

    el('hintBudget').textContent = p.budgetCap > 0
      ? `Срезано лимитом: ${fmtInt(rep.budgetTrimmedUnits)} ед. (без лимита: ${fmtMoney(rep.uncappedOrderCost)} р.)`
      : '0 — без ограничения бюджета';
  }

  function syncMultiSelectLabels() {
    for (const [key, meta] of Object.entries(MS_META)) {
      const selSet = state.msFilters[key];
      const lblEl = el(meta.labelId);
      const trigEl = document.querySelector(`[data-ms-trigger="${key}"]`);
      if (!lblEl) continue;

      if (key === 'plus' && (selSet.size === 0 || selSet.size >= 2)) {
        lblEl.textContent = meta.defaultText;
        trigEl?.classList.remove('has-active-ms');
        continue;
      }
      if (selSet.size === 0) {
        lblEl.textContent = meta.defaultText;
        trigEl?.classList.remove('has-active-ms');
        continue;
      }
      trigEl?.classList.add('has-active-ms');
      if (selSet.size === 1) {
        const onlyVal = [...selSet][0];
        const found = (state.msOptions[key] || []).find((o) => o.value === onlyVal);
        if (key === 'plus') {
          lblEl.textContent = onlyVal === 'checked' ? '+ : ✓' : '+ : пусто';
        } else {
          lblEl.textContent = found ? found.shortLabel || found.label : onlyVal;
        }
      } else {
        lblEl.textContent = `${meta.prefix}: ${selSet.size}`;
      }
    }
  }

  function closeAllMultiSelectMenus(exceptKey = null) {
    for (const [key, meta] of Object.entries(MS_META)) {
      if (key === exceptKey) continue;
      const menu = el(meta.menuId);
      const trig = document.querySelector(`[data-ms-trigger="${key}"]`);
      if (menu && !menu.classList.contains('hidden')) {
        menu.classList.add('hidden');
        trig?.setAttribute('aria-expanded', 'false');
      }
    }
    if (exceptKey !== 'searchName') {
      el('ddSearchNameMenu')?.classList.add('hidden');
    }
  }

  function renderMultiSelectMenu(key) {
    const meta = MS_META[key];
    if (!meta) return;
    const listEl = el(meta.listId);
    if (!listEl) return;

    const searchInp = document.querySelector(`[data-ms-search="${key}"]`);
    const q = (searchInp?.value || '').trim().toLowerCase();
    const opts = state.msOptions[key] || [];
    const selSet = state.msFilters[key];

    const filtered = q
      ? opts.filter((o) => o.searchLC.includes(q))
      : opts;

    const limit = state.msLimits[key] || 500;
    const visible = filtered.slice(0, limit);
    const remaining = filtered.length - visible.length;

    if (visible.length === 0) {
      listEl.innerHTML = '<div class="muted" style="padding:10px 8px;text-align:center">Ничего не найдено</div>';
      return;
    }

    const rowsHtml = visible.map((o) => {
      const checked = selSet.has(o.value);
      return `<div class="supplier-dd-row ${checked ? 'active-filter' : ''}">
        <label class="ms-dd-option-label" title="${esc(o.label)}">
          <input type="checkbox" class="supplier-dd-check" data-ms-check="${key}" value="${esc(o.value)}" ${checked ? 'checked' : ''} />
          <span class="ms-dd-option-text">${esc(o.label)}</span>
        </label>
      </div>`;
    }).join('');

    const moreHtml = remaining > 0
      ? `<div style="padding:6px 8px;text-align:center">
          <button type="button" class="btn btn-beige btn-xs" data-ms-more="${key}">Показать ещё (${fmtInt(remaining)})</button>
        </div>`
      : '';

    listEl.innerHTML = rowsHtml + moreHtml;
  }

  function renderSearchNameDropdown() {
    const menuEl = el('ddSearchNameMenu');
    const listEl = el('listSearchNameMatches');
    if (!menuEl || !listEl || !state.report) return;

    const q = (el('inpSearch')?.value || '').trim().toLowerCase();
    const opts = state.msOptions.nomenclature || [];
    const selSet = state.msFilters.nomenclature;

    const matches = q
      ? opts.filter((o) => o.searchLC.includes(q))
      : opts;

    const visible = matches.slice(0, state.searchNameLimit || 300);
    const remaining = matches.length - visible.length;

    if (visible.length === 0) {
      listEl.innerHTML = '<div class="muted" style="padding:10px 8px;text-align:center">Совпадений по номенклатуре не найдено</div>';
      return;
    }

    const rowsHtml = visible.map((o) => {
      const checked = selSet.has(o.value);
      return `<div class="supplier-dd-row ${checked ? 'active-filter' : ''}">
        <label class="ms-dd-option-label" title="${esc(o.label)}">
          <input type="checkbox" class="supplier-dd-check" data-search-name-check="1" value="${esc(o.value)}" ${checked ? 'checked' : ''} />
          <span class="ms-dd-option-text">${esc(o.label)}</span>
        </label>
      </div>`;
    }).join('');

    const moreHtml = remaining > 0
      ? `<div style="padding:6px 8px;text-align:center">
          <button type="button" class="btn btn-beige btn-xs" id="btnSearchNameMore">Показать ещё (${fmtInt(remaining)})</button>
        </div>`
      : '';

    listEl.innerHTML = rowsHtml + moreHtml;
  }

  function populateFilterDropdowns(rep) {
    const whSet = state.msFilters.warehouse;
    const grpSet = state.msFilters.group;
    const skuSet = state.msFilters.sku;

    state.msOptions.warehouse = (rep.warehouses || []).map((w) => {
      const label = `${w.warehouse} — ${fmtMoney(w.totalOrderCost)} р. (${w.orderItems}/${w.totalItems})`;
      return { value: w.warehouse, shortLabel: w.warehouse, label, searchLC: w.warehouse.toLowerCase() };
    });

    const grpAgg = new Map();
    for (const g of rep.groups || []) {
      grpAgg.set(g.group, { group: g.group, orderItemCount: 0 });
    }
    const skuAgg = new Map();
    const nomAgg = new Map();
    let plusCheckedTotal = 0;
    let plusUncheckedTotal = 0;
    const ratingCounts = [0, 0, 0, 0, 0, 0];
    let cntOrder = 0;
    let cntOutliers = 0;
    let cntOverstock = 0;
    let cntZero = 0;
    let cntManual = 0;

    for (let i = 0; i < rep.items.length; i++) {
      const it = rep.items[i];
      if (state.sales12Only && !(Number(it.sumSalesLast12M) > 0)) continue;
      if (state.unmarkedOnly && state.staryoRows.has(it.excelRow)) continue;
      if (whSet.size > 0 && !whSet.has(it.warehouse)) continue;

      if (it.finalOrderQty > 0) {
        const gEntry = grpAgg.get(it.group) || { group: it.group, orderItemCount: 0 };
        gEntry.orderItemCount += 1;
        grpAgg.set(it.group, gEntry);
      } else if (!grpAgg.has(it.group)) {
        grpAgg.set(it.group, { group: it.group, orderItemCount: 0 });
      }

      if (grpSet.size > 0 && !grpSet.has(it.group)) continue;

      const rawSku = String(it.sku || '').trim();
      if (rawSku) {
        let sEntry = skuAgg.get(rawSku);
        if (!sEntry) {
          sEntry = { sku: rawSku, orderItemCount: 0 };
          skuAgg.set(rawSku, sEntry);
        }
        if (it.finalOrderQty > 0) sEntry.orderItemCount += 1;
      }

      if (skuSet.size > 0 && !skuSet.has(rawSku)) continue;

      const rawName = String(it.name || '').trim();
      if (rawName) {
        let nEntry = nomAgg.get(rawName);
        if (!nEntry) {
          nEntry = { name: rawName, orderItemCount: 0 };
          nomAgg.set(rawName, nEntry);
        }
        if (it.finalOrderQty > 0) nEntry.orderItemCount += 1;
      }

      if (state.staryoRows.has(it.excelRow)) plusCheckedTotal += 1;
      else plusUncheckedTotal += 1;

      const seg = Math.min(5, Math.max(0, Number(it.salesSegment) || 0));
      ratingCounts[seg] += 1;
      if (it.finalOrderQty > 0) cntOrder += 1;
      if (it.outlierMonths > 0) cntOutliers += 1;
      if (it.isOverstock) cntOverstock += 1;
      if (it.closingStock <= 0) cntZero += 1;
      if (it.manualOverride != null) cntManual += 1;
    }

    state.msOptions.group = [...grpAgg.values()].map((g) => ({
      value: g.group,
      shortLabel: g.group,
      label: `${g.group} (к закупке: ${g.orderItemCount})`,
      searchLC: g.group.toLowerCase(),
    }));

    const skuList = [...skuAgg.values()].sort((a, b) => ruCollator.compare(a.sku, b.sku));
    state.msOptions.sku = skuList.map((s) => ({
      value: s.sku,
      shortLabel: s.sku,
      label: `${s.sku} (к закупке: ${s.orderItemCount})`,
      searchLC: s.sku.toLowerCase(),
    }));

    const nomList = [...nomAgg.values()].sort((a, b) => ruCollator.compare(a.name, b.name));
    state.msOptions.nomenclature = nomList.map((n) => ({
      value: n.name,
      shortLabel: n.name,
      label: `${n.name} (к закупке: ${n.orderItemCount})`,
      searchLC: n.name.toLowerCase(),
    }));

    state.msOptions.plus = [
      { value: 'checked', shortLabel: '+ : ✓', label: `Отмеченные галочкой «✓» (${fmtInt(plusCheckedTotal)})`, searchLC: 'отмеченные галочкой +' },
      { value: 'unchecked', shortLabel: '+ : пусто', label: `Без галочки (${fmtInt(plusUncheckedTotal)})`, searchLC: 'без галочки пустые' },
    ];

    state.msOptions.rating = [
      { value: '5', shortLabel: '5-Высокий', label: `5-Высокий (${fmtInt(ratingCounts[5])})`, searchLC: '5-высокий' },
      { value: '4', shortLabel: '4-Выше среднего', label: `4-Выше среднего (${fmtInt(ratingCounts[4])})`, searchLC: '4-выше среднего' },
      { value: '3', shortLabel: '3-Средний', label: `3-Средний (${fmtInt(ratingCounts[3])})`, searchLC: '3-средний' },
      { value: '2', shortLabel: '2-Ниже среднего', label: `2-Ниже среднего (${fmtInt(ratingCounts[2])})`, searchLC: '2-ниже среднего' },
      { value: '1', shortLabel: '1-Низкий', label: `1-Низкий (${fmtInt(ratingCounts[1])})`, searchLC: '1-низкий' },
      { value: '0', shortLabel: '0-Нет продаж', label: `0-Нет продаж (${fmtInt(ratingCounts[0])})`, searchLC: '0-нет продаж' },
    ];

    state.msOptions.status = [
      { value: 'order', shortLabel: 'Только Заказ > 0', label: `Только Заказ > 0 (${fmtInt(cntOrder)})`, searchLC: 'только заказ > 0' },
      { value: 'outliers', shortLabel: 'Подавленные выбросы', label: `⚡ Подавленные опт-выбросы (${fmtInt(cntOutliers)})`, searchLC: 'подавленные опт-выбросы' },
      { value: 'overstock', shortLabel: 'Неликвиды / избыток', label: `Неликвиды / избыток (${fmtInt(cntOverstock)})`, searchLC: 'неликвиды избыток' },
      { value: 'zero', shortLabel: 'Нулевой остаток', label: `Нулевой остаток (${fmtInt(cntZero)})`, searchLC: 'нулевой остаток' },
      { value: 'manual', shortLabel: 'Изменённые вручную', label: `Изменённые вручную (${fmtInt(cntManual)})`, searchLC: 'изменённые вручную' },
    ];

    if (el('fltWarehouse')) {
      el('fltWarehouse').value = whSet.size === 1 ? [...whSet][0] : '';
    }

    syncMultiSelectLabels();
    for (const [key, meta] of Object.entries(MS_META)) {
      if (!el(meta.menuId)?.classList.contains('hidden')) {
        renderMultiSelectMenu(key);
      }
    }
    if (!el('ddSearchNameMenu')?.classList.contains('hidden')) {
      renderSearchNameDropdown();
    }

    // Уникальные поставщики с учётом выбранных складов (поле «Все поставщики» остаётся без изменений)
    const supAgg = new Map();
    for (const s of rep.suppliers) {
      if (whSet.size > 0 && !whSet.has(s.warehouse)) continue;
      const prev = supAgg.get(s.supplier);
      if (!prev) {
        supAgg.set(s.supplier, { value: s.supplier, supplier: s.supplier, totalOrderCost: s.totalOrderCost, orderItems: s.orderItems });
      } else {
        prev.totalOrderCost = Math.round((prev.totalOrderCost + s.totalOrderCost) * 100) / 100;
        prev.orderItems += s.orderItems;
      }
    }
    const uniqueSuppliers = [...supAgg.values()].sort((a, b) => b.totalOrderCost - a.totalOrderCost || ruCollator.compare(a.supplier, b.supplier));

    const prevSup = el('fltSupplier')?.value || '';
    if (el('fltSupplier')) {
      el('fltSupplier').innerHTML = `<option value="">Все поставщики</option>` +
        uniqueSuppliers.map((s) => `<option value="${esc(s.supplier)}">${esc(s.supplier)} — ${fmtMoney(s.totalOrderCost)} р. (${s.orderItems})</option>`).join('');
      if (prevSup && ![...el('fltSupplier').options].some((o) => o.value === prevSup)) {
        // Выбранный поставщик скрыт фильтром складов (он на другом складе):
        // сохраняем выбор дополнительной опцией. Раньше смена складов молча
        // сбрасывала поставщика — и «Сделать автозаказ» отказывал с «Выберите
        // поставщиков…», хотя склад такого поставщика однозначен.
        el('fltSupplier').insertAdjacentHTML('beforeend', `<option value="${esc(prevSup)}">${esc(prevSup)}</option>`);
      }
      if ([...el('fltSupplier').options].some((o) => o.value === prevSup)) {
        el('fltSupplier').value = prevSup;
      }
    }

    renderSupplierDropdownMenu(rep, uniqueSuppliers);
  }

  function renderSupplierDropdownMenu(rep, uniqueSuppliers) {
    const activeSup = el('fltSupplier')?.value || '';
    const filterQuery = (el('inpSupplierFilter')?.value || '').trim().toLowerCase();

    let checkedCount = 0;
    let checkedSum = 0;
    for (const s of uniqueSuppliers) {
      if (isSupplierChecked(s.supplier)) {
        checkedCount += 1;
        checkedSum += Number(s.totalOrderCost) || 0;
      }
    }
    checkedSum = Math.round(checkedSum * 100) / 100;

    const labelEl = el('supplierDropdownLabel');
    if (labelEl) {
      if (activeSup) {
        const found = uniqueSuppliers.find((s) => s.supplier === activeSup);
        labelEl.textContent = found
          ? `${found.supplier} — ${fmtMoney(found.totalOrderCost)} р. (${found.orderItems})`
          : activeSup;
      } else if (checkedCount > 0) {
        labelEl.textContent = `Выбрано: ${checkedCount} пост. — ${fmtMoney(checkedSum)} р.`;
      } else {
        labelEl.textContent = 'Все поставщики';
      }
    }

    const listEl = el('supplierDropdownList');
    if (!listEl) return;

    const visibleSuppliers = filterQuery
      ? uniqueSuppliers.filter((s) => s.supplier.toLowerCase().includes(filterQuery))
      : uniqueSuppliers;

    const allRowHtml = `<div class="supplier-dd-row ${activeSup === '' ? 'active-filter' : ''}">
      <button type="button" class="supplier-dd-item-btn" data-sup-select="" style="font-weight:700">
        Показать всех в таблице (${uniqueSuppliers.length})
      </button>
    </div>`;

    const rowsHtml = visibleSuppliers.map((s) => {
      const isChecked = isSupplierChecked(s.supplier);
      const isActive = activeSup === s.supplier;
      return `<div class="supplier-dd-row ${isActive ? 'active-filter' : ''}">
        <input type="checkbox" class="supplier-dd-check" data-sup-check="${esc(s.supplier)}" ${isChecked ? 'checked' : ''} title="Включить заказы поставщика в статус «Готов к отправке» и выгрузку Excel" />
        <button type="button" class="supplier-dd-item-btn" data-sup-select="${esc(s.supplier)}" title="Фильтр таблицы по поставщику: ${esc(s.supplier)}">
          ${esc(s.supplier)}
        </button>
        <span class="supplier-dd-sum">${fmtMoney(s.totalOrderCost)} р. (${s.orderItems})</span>
      </div>`;
    }).join('');

    listEl.innerHTML = allRowHtml + rowsHtml;
  }

  function renderKPIs(rep) {
    syncStockSearchControls();
    renderSafetyStatus();
    const firstP = rep.periods[0]?.label || '';
    const lastP = rep.periods[rep.periods.length - 1]?.label || '';
    const savedSuffix = state.savedFileName
      ? ` • ${state.savedFileName}`
      : '';
    el('fileMetaLine').textContent =
      `${rep.fileName} • Период: ${firstP} — ${lastP}${savedSuffix}`;

    // Бюджет — заказы всех поставщиков выбранного склада, независимо от галочек и прочих фильтров.
    const sourceItems = rep.items || [];

    let checkedBudget = 0;
    const activeWarehouses = activeWarehouseSet();
    for (const it of sourceItems) {
      if (activeWarehouses !== null && !activeWarehouses.has(it.warehouse || '')) continue;
      checkedBudget += calcLineSum(it.finalOrderQty, it.purchasePrice);
    }
    checkedBudget = Math.round(checkedBudget * 100) / 100;

    el('kpiOrderCost').textContent = `${fmtMoney(checkedBudget)} руб.`;
    renderCurrentSupplier();
    renderOrderActionButtons();

    const readyRows = rep.suppliers.filter((s) => s.orderItems > 0 && warehouseIsActive(s.warehouse) && isSupplierChecked(s.supplier));
    el('cntTabSuppliers').textContent = readyRows.length;
    el('cntTabOverstock').textContent = rep.overstockItemsCount;
    // Скрытая вкладка «Поставщики» не перестраивается на каждый пересчёт KPI —
    // откладываем до её открытия (переключатель догоняет по флагу).
    if (state.activeTab==='suppliers')renderSuppliersView(rep);
    else state.pendingSuppliersRender=true;
  }

  function recomputeFilteredList() {
    if (!state.report) {
      state.filteredItems = [];
      return;
    }
    const qName = (el('inpSearch')?.value || '').trim().toLowerCase();
    const whSet = state.msFilters.warehouse;
    const grpSet = state.msFilters.group;
    const skuSet = state.msFilters.sku;
    const nomSet = state.msFilters.nomenclature;
    const plusSet = state.msFilters.plus;
    const ratSet = state.msFilters.rating;
    const stSet = state.msFilters.status;
    const sup = el('fltSupplier')?.value || '';

    let anyCheckedMatchesSearch = false;
    if (nomSet.size > 0 && qName) {
      for (const n of nomSet) {
        if (n.toLowerCase().includes(qName)) {
          anyCheckedMatchesSearch = true;
          break;
        }
      }
    }

    const src = state.report.items;
    const list = [];
    for (let i = 0; i < src.length; i++) {
      let it = src[i];
      if (state.comparison) {
        const row = state.comparison.get(it.excelRow);
        if (!row || !row.matches) continue;
        // Protected working filters stay bypassed; column filters and the name search narrow the union.
        it = {...it, salesSegment: row.currentRating};
      } else {
        if (state.sales12Only && !(Number(it.sumSalesLast12M) > 0)) continue;
        if (state.unmarkedOnly && state.staryoRows.has(it.excelRow)) continue;
      }
      if (whSet.size > 0 && !whSet.has(it.warehouse)) continue;
      if (grpSet.size > 0 && !grpSet.has(it.group)) continue;
      if (skuSet.size > 0 && !skuSet.has(String(it.sku || '').trim())) continue;

      if (state.comparison) {
        if (nomSet.size > 0 && ![...nomSet].some(label => comparisonHasProperty(it, label))) continue;
        if (qName && !(it._nameLC ?? String(it.name || '').toLowerCase()).includes(qName)) continue;
      } else if (nomSet.size > 0) {
        const nameKey = String(it.name || '').trim();
        if (!qName || anyCheckedMatchesSearch) {
          if (!nomSet.has(nameKey)) continue;
        } else if (!nomSet.has(nameKey) && !(it._nameLC ?? String(it.name || '').toLowerCase()).includes(qName)) {
          continue;
        }
      } else if (qName && !(it._nameLC ?? String(it.name || '').toLowerCase()).includes(qName)) {
        continue;
      }

      if (plusSet.size === 1) {
        const hasPlus = state.staryoRows.has(it.excelRow);
        if (plusSet.has('checked') && !hasPlus) continue;
        if (plusSet.has('unchecked') && hasPlus) continue;
      }

      const itemSup = it._supNorm || it.supplier || '(Поставщик не указан)';
      if (sup && itemSup !== sup) continue;

      if (ratSet.size > 0 && !ratSet.has(String(it.salesSegment))) continue;

      if (stSet.size > 0) {
        const matchStatus =
          (stSet.has('order') && (it.finalOrderQty > 0 || state.highlightedOrderRows.has(it.excelRow))) ||
          (stSet.has('outliers') && it.outlierMonths > 0) ||
          (stSet.has('overstock') && it.isOverstock) ||
          (stSet.has('zero') && it.closingStock <= 0) ||
          (stSet.has('manual') && it.manualOverride != null);
        if (!matchStatus) continue;
      }

      if (!matchesExcelFilters(it)) continue;
      list.push(it);
    }

    const key = state.sortKey;
    const mult = state.sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (propertyRowOrder) {
        const aRank = propertyRowOrder.get(a.excelRow) ?? Number.MAX_SAFE_INTEGER;
        const bRank = propertyRowOrder.get(b.excelRow) ?? Number.MAX_SAFE_INTEGER;
        if (aRank !== bRank) return aRank - bRank;
      }
      if (key === '_staryoChecked') {
        const ca = state.staryoRows.has(a.excelRow) ? 1 : 0;
        const cb = state.staryoRows.has(b.excelRow) ? 1 : 0;
        if (ca !== cb) return (ca - cb) * mult;
        return a.excelRow - b.excelRow;
      }
      if(key==='finalOrderQty' && state.highlightedOrderRows.size){
        const aOrder=Number(a.finalOrderQty)>0 || state.highlightedOrderRows.has(a.excelRow);
        const bOrder=Number(b.finalOrderQty)>0 || state.highlightedOrderRows.has(b.excelRow);
        if(aOrder!==bOrder)return aOrder?-1:1;
      }
      const va = a[key];
      const vb = b[key];
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * mult;
        return a.excelRow - b.excelRow;
      }
      return ruCollator.compare(String(va ?? ''), String(vb ?? '')) * mult;
    });

    if(state.comparison) el('comparisonHint').textContent=`Сравнение с эталоном: ${list.length} позиций. Новая номенклатура ИЛИ галочка в эталоне + рост остатка ИЛИ рейтинг 1–5 → 0. Фильтры столбцов и поиск работают по результатам сравнения; в фильтре «Номенклатура» — только свойства сравнения. Для выхода нажмите любую вкладку.`;
    state.filteredItems = list;
    state.vStart = 0;
    state.vEnd = 0;
    el('cntTabTable').textContent = list.length;
  }

  function renderTableFooter() {
    const tfoot = el('tableFoot');
    const slice = state.filteredItems;
    const total = slice.length;
    const allTotal = state.report?.totalItems ?? total;

    if (total === 0) {
      el('paginationInfo').textContent = 'Нет строк по выбранным фильтрам';
      if (tfoot) tfoot.innerHTML = '';
      return;
    }

    let orderRows = 0;
    let orderUnits = 0;
    let orderSum = 0;
    for (const it of slice) {
      const qty = Math.max(0, Math.round(Number(it.finalOrderQty) || 0));
      const lineSum = calcLineSum(qty, it.purchasePrice);
      if (qty > 0) {
        orderRows += 1;
        orderUnits += qty;
      }
      orderSum += lineSum;
    }
    const roundedOrderSum = Math.round(orderSum * 100) / 100;

    el('paginationInfo').textContent =
      `Отображены все строки: ${fmtInt(total)} из ${fmtInt(allTotal)} • К закупке: ${fmtInt(orderRows)} SKU / ${fmtInt(orderUnits)} шт. • Сумма закупки: ${fmtMoney(roundedOrderSum)} руб.`;

    const leadColspan = 10; // «+» (пометка «Старьё») + №..Остаток — колонки слева от числовых итого
    if (tfoot) {
      tfoot.innerHTML = `<tr>
        <td colspan="${leadColspan}" style="text-align:right;color:var(--text-muted)">Итого (к закупке: ${fmtInt(orderRows)} поз.):</td>
        <td class="num-col col-5digits" style="color:var(--primary)">${fmtInt(orderUnits)}</td>
        <td class="num-col"></td>
        <td class="num-col"></td>
        <td class="num-col">${fmtMoney(roundedOrderSum)}</td>
        <td>руб.</td>
      </tr>`;
    }
  }

  // Подсветка ячеек только столбца «Склад» таблицы Номенклатуры:
  // «Склад Мир» — светло-зелёный, «Склад Кореличи» — бежевый.
  function whCellTintClass(warehouse) {
    const wh=String(warehouse||'').toLowerCase();
    if(wh.includes('корел'))return ' wh-korelichi';
    if(wh.includes('мир'))return ' wh-mir';
    return '';
  }

  function buildTableRowHTML(it, index) {
    const isSelected = it.excelRow === state.selectedExcelRow;
    const hasAutoOrder = it.autoOrderQty > 0;
    const hasPlus = state.staryoRows.has(it.excelRow);
    const segNum = Number(it.salesSegment) || 0;
    // Б82: пока сохранение количества ещё в полёте, ячейка показывает
    // введённое значение из pendingOverrides, а не устаревшее из строки.
    const pendingQty = state.pendingOverrides.get(it.excelRow);
    const effQty = pendingQty === undefined ? (Number(it.finalOrderQty) || 0) : pendingQty;
    const lineSum = calcLineSum(effQty, it.purchasePrice);

    const rowCls = [
      hasAutoOrder ? 'auto-order-row' : '',
      isSelected ? 'selected-row' : '',
    ].filter(Boolean).join(' ');

    const isOrderHighlighted = state.highlightedOrderRows.has(it.excelRow);
    const whTintCls = whCellTintClass(it.warehouse);
    const qtyCls = [
      'qty-input',
      effQty > 0 ? 'has-order' : '',
      isOrderHighlighted ? 'order-highlighted' : '',
      isOrderHighlighted ? whTintCls.trim() : '',
      // Б79: нулевые остатки — только овал в столбце «Заказ», бледно-жёлтый;
      // стандартная подсветка цветом склада имеет приоритет.
      !isOrderHighlighted && state.highlightZeroStock && Number(it.closingStock) === 0 ? 'zero-order-hl' : '',
    ].filter(Boolean).join(' ');

    // Приглушённый красный «+» — поставщик строки отличается от исходного
    // (ручная замена, включая восстановленную из хранилища при загрузке ведомости).
    const supOriginal = state.supplierOriginals?.[it.excelRow] ?? null;
    const supOverridden = supOriginal !== null && String(supOriginal) !== String(it.supplier || '');
    const supBtnTitle = supOverridden ? `Вернуть исходного поставщика: ${esc(supOriginal)}` : 'Заменить поставщика в строке';
    const supCellTitle = esc(it.supplier) + (supOverridden ? ` (было: ${esc(supOriginal)})` : '');

    return `<tr data-row="${it.excelRow}" class="${rowCls}">
      <td class="plus-cell"><input type="checkbox" class="plus-input${hasPlus ? ' has-plus' : ''}" ${hasPlus ? 'checked' : ''} data-plus-row="${it.excelRow}" title="Отметить галочкой для выгрузки «Старьё»" aria-label="Отметить галочку" /></td>
      <td class="row-number-cell">${index + 1}</td>
      <td class="wh-cell${whCellTintClass(it.warehouse)}" title="${esc(it.warehouse)}">${esc(it.warehouse)}</td>
      <td class="grp-cell" title="${esc(it.group)}">${esc(it.group)}</td>
      <td class="sku-cell"><span class="sku-main" data-copy-sku="${esc(it.sku)}" title="Артикул (клик — копировать)">${esc(it.sku)}</span><span class="sku-barcode" data-copy-barcode="${esc(it.barcode || '')}" title="Штрихкод (клик — копировать)">${esc(it.barcode || '')}</span></td>
      <td class="name-cell" data-stock-row="${it.excelRow}" tabindex="0" aria-describedby="warehouseStockPopover"><input class="name-edit-input" type="text" data-edit-name="${it.excelRow}" aria-label="Номенклатура, строка ${it.excelRow}" spellcheck="false" autocomplete="off" maxlength="500" title="Редактирование: ввод; копирование/вставка — Ctrl+C / Ctrl+V" value="${esc(it.name)}" />${state.comparison?.get(it.excelRow)?.reason?`<div class="comparison-reason">${esc(state.comparison.get(it.excelRow).reason)}</div>`:''}</td>
      <td class="unit-cell">шт.</td>
      <td class="journal-cell" data-journal-row="${it.excelRow}">${renderJournalCell(it)}</td>
      <td class="seg-cell" data-rating-row="${it.excelRow}"><span class="seg-pill seg-${segNum}" data-rating-row="${it.excelRow}">${segNum}</span></td>
      <td class="num-col col-5digits">${fmtInt(it.sumSalesLast12M)}</td>
      <td class="num-col col-5digits">${fmtStock(it.closingStock)}</td>
      <td class="num-col col-5digits order-cell" onclick="event.stopPropagation()">
        <div class="qty-editor">
          <input type="text" autocomplete="off" class="${qtyCls}" value="${textQtyDisplay(it)}" data-qty-row="${it.excelRow}" data-text-row="${it.excelRow}" />
        </div>
      </td>
      <td class="num-col">${fmtMoney(it.purchasePrice)}</td>
      <td class="num-col">${fmtRetail(it)}</td>
      <td class="num-col" data-sum-row="${it.excelRow}" style="font-weight:${lineSum > 0 ? '700' : '400'}">${fmtMoney(lineSum)}</td>
      <td class="sup-cell" title="${supCellTitle}"><button type="button" class="sup-swap-btn${supOverridden ? ' sup-swap-btn--overridden' : ''}" data-supswap-row="${it.excelRow}" title="${supBtnTitle}" aria-label="${supBtnTitle}">+</button><span class="sup-name">${esc(it.supplier || '')}</span></td>
    </tr>`;
  }

  function virtualSpacerHTML(heightPx, colspan) {
    return `<tr class="virtual-spacer" aria-hidden="true"><td colspan="${colspan}" style="height:${heightPx}px"></td></tr>`;
  }

  // Плавная прокрутка: вместо пересборки всего tbody (парсинг ~110 строк на каждый
  // выход за окно — источник рывков и «разъезжания») дописываем и удаляем только
  // «дельту» строк. Распорки пересчитываются в том же кадре: суммарная высота
  // всегда равна total*VIRTUAL_ROW_HEIGHT. Большой прыжок без перекрытия окон
  // и повреждённая структура уходят в полную перерисовку (force-путь).
  function patchVirtualWindow(tbody, slice, start, end) {
    const rows = [...tbody.querySelectorAll('tr[data-row]')];
    const oldStart = state.vStart, oldEnd = state.vEnd;
    if (rows.length !== oldEnd - oldStart || rows.length === 0) return false;
    if (slice[oldStart]?.excelRow !== Number(rows[0]?.dataset.row)) return false;
    if (slice[oldEnd - 1]?.excelRow !== Number(rows[rows.length - 1]?.dataset.row)) return false;
    if (start >= oldEnd || end <= oldStart) return false; // нет перекрытия — полная перерисовка
    const rowH = VIRTUAL_ROW_HEIGHT, total = slice.length;
    const headRemove = Math.max(0, Math.min(start, oldEnd) - oldStart);
    const tailRemove = Math.max(0, oldEnd - Math.max(end, oldStart));
    rows.slice(0, headRemove).forEach(row => row.remove());
    if (tailRemove) rows.slice(rows.length - tailRemove).forEach(row => row.remove());
    const headAddEnd = Math.min(oldStart, end);
    if (headAddEnd > start) {
      const html = [];
      for (let i = start; i < headAddEnd; i++) html.push(buildTableRowHTML(slice[i], i));
      rows[headRemove].insertAdjacentHTML('beforebegin', html.join(''));
    }
    const tailAddStart = Math.max(oldEnd, start);
    if (end > tailAddStart) {
      const html = [];
      for (let i = tailAddStart; i < end; i++) html.push(buildTableRowHTML(slice[i], i));
      rows[rows.length - tailRemove - 1].insertAdjacentHTML('afterend', html.join(''));
    }
    state.vStart = start; state.vEnd = end;
    const colspan = state.staryoMode ? 17 : 16;
    const topPx = Math.round(start * rowH), bottomPx = Math.round((total - end) * rowH);
    let topSpacer = tbody.firstElementChild?.classList.contains('virtual-spacer') ? tbody.firstElementChild : null;
    let bottomSpacer = tbody.lastElementChild?.classList.contains('virtual-spacer') && tbody.lastElementChild !== topSpacer ? tbody.lastElementChild : null;
    if (topPx > 0) {
      if (topSpacer) topSpacer.firstElementChild.style.height = `${topPx}px`;
      else tbody.insertAdjacentHTML('afterbegin', virtualSpacerHTML(topPx, colspan));
    } else topSpacer?.remove();
    if (bottomPx > 0) {
      if (bottomSpacer) bottomSpacer.firstElementChild.style.height = `${bottomPx}px`;
      else tbody.insertAdjacentHTML('beforeend', virtualSpacerHTML(bottomPx, colspan));
    } else bottomSpacer?.remove();
    return true;
  }

  function computeVirtualRange(total) {
    if (total <= VIRTUAL_THRESHOLD) {
      return { start: 0, end: total };
    }
    const tableEl = el('itemsTable');
    const rowH = VIRTUAL_ROW_HEIGHT;
    let relScrollTop = 0;
    if (tableEl) {
      relScrollTop = el('tableScrollContainer').scrollTop;
    }
    const firstVisible = Math.floor(relScrollTop / rowH);
    const viewportRows = Math.ceil((el('tableScrollContainer').clientHeight || 900) / rowH);
    let start = Math.max(0, firstVisible - VIRTUAL_OVERSCAN);
    let end = Math.min(total, firstVisible + viewportRows + VIRTUAL_OVERSCAN);
    if (end - start < VIRTUAL_WINDOW) {
      end = Math.min(total, start + VIRTUAL_WINDOW);
      if (end - start < VIRTUAL_WINDOW) {
        start = Math.max(0, end - VIRTUAL_WINDOW);
      }
    }
    return { start, end };
  }

  // Батч-69: фактический шаг строки — средний по всему отрисованному
  // окну (первая/последняя строки): единичные подрагивания высоты
  // отдельных строк на среднем не сказываются. Вызывается только из
  // клавиатурной навигации, НЕ из колёсной отрисовки окна.
  let lastPitchCalibrateAt = 0;
  function calibrateRowPitch() {
    // Б75: геометрию не меряем на каждое нажатие стрелки — при быстром
    // скроллинге это пересчёт вёрстки в главном потоке на каждый шаг.
    const nowMs = performance.now();
    if (VIRTUAL_ROW_HEIGHT > 0 && nowMs - lastPitchCalibrateAt < 300) return false;
    lastPitchCalibrateAt = nowMs;
    const rows = el('tableBody')?.querySelectorAll('tr[data-row]');
    if (!rows || rows.length < 2) return false;
    const first = rows[0].getBoundingClientRect(), last = rows[rows.length - 1].getBoundingClientRect();
    const p = (last.top - first.top) / (rows.length - 1);
    if (!(p > 8 && p < 80) || Math.abs(p - VIRTUAL_ROW_HEIGHT) < 0.01) return false;
    VIRTUAL_ROW_HEIGHT = p;
    return true;
  }

  // Батч-69/71: высота области просмотра кратна целому числу строк —
  // частично обрезанных строк внизу нет, позиции строк не «плывут».
  // Б71: измерение всегда от ПОЛНОЙ доступной высоты: сначала снимаем
  // ранее зафиксированную высоту, иначе один раз измеренная меньшая
  // высота (окно ещё не развернулось) «съедала» 3–4 строки навсегда.
  // Теряется меньше одной строки.
  function snapTableViewportToRows() {
    const c = el('tableScrollContainer'); if (!c) return;
    c.style.flex = ''; c.style.height = '';
    if (!c.clientHeight) return;
    const head = el('itemsTable')?.querySelector('thead');
    if (!head) return;
    const headerH = head.getBoundingClientRect().height, H = VIRTUAL_ROW_HEIGHT;
    if (!(headerH > 0) || !(H > 0)) return;
    const k = Math.floor((c.clientHeight - headerH) / H);
    if (k < 3) return;
    const desiredClient = headerH + k * H;
    if (c.clientHeight - desiredClient < 0.5) return;
    const extra = c.offsetHeight - c.clientHeight;
    c.style.flex = '0 0 auto';
    c.style.height = `${Math.round(desiredClient + extra)}px`;
  }

  // Б75: индекс excelRow -> позиция в отфильтрованном списке; строится
  // один раз на список, а не линейным поиском на каждое нажатие стрелки.
  let filteredIdxSrc = null;
  let filteredIdxCache = null;
  function filteredIndexOf(excelRow) {
    if (filteredIdxSrc !== state.filteredItems) {
      filteredIdxSrc = state.filteredItems;
      filteredIdxCache = new Map();
      state.filteredItems.forEach((it, i) => filteredIdxCache.set(it.excelRow, i));
    }
    const v = filteredIdxCache.get(excelRow);
    return v === undefined ? -1 : v;
  }

  function selectedSupplierForOrderJump() {
    const active = (el('fltSupplier')?.value || '').trim();
    if (active) return normalizeSupName(active);
    const supplierFilter = state.colFilters?.supplier;
    if (Array.isArray(supplierFilter) && supplierFilter.length === 1) return normalizeSupName(supplierFilter[0]);
    const selectedRow = state.rowMap.get(Number(state.selectedExcelRow));
    return selectedRow?.supplier ? normalizeSupName(selectedRow.supplier) : '';
  }

  function jumpToLastFilledOrderForSelectedSupplier() {
    const supplier = selectedSupplierForOrderJump();
    if (!supplier) {
      showToast('Выберите поставщика, чтобы перейти к последней строке его заказа');
      return null;
    }
    let target = null, targetIndex = -1;
    for (let i = 0; i < state.filteredItems.length; i++) {
      const item = state.filteredItems[i];
      if (normalizeSupName(item.supplier) === supplier && Number(item.finalOrderQty) > 0) {
        target = item;
        targetIndex = i;
      }
    }
    if (!target) {
      showToast('У выбранного поставщика нет заполненных строк заказа в текущем списке');
      return null;
    }
    const container = el('tableScrollContainer');
    const headerHeight = el('itemsTable')?.querySelector('thead')?.getBoundingClientRect().height || 0;
    const rowTop = headerHeight + targetIndex * VIRTUAL_ROW_HEIGHT;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    container.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(rowTop - container.clientHeight + VIRTUAL_ROW_HEIGHT * 3)));
    state.selectedExcelRow = target.excelRow;
    if (state.filteredItems.length > VIRTUAL_THRESHOLD) renderTableBodyWindow(true);
    const markTarget = () => {
      const body = el('tableBody');
      body.querySelectorAll('tr.selected-row').forEach(row => row.classList.remove('selected-row'));
      body.querySelector(`tr[data-row="${target.excelRow}"]`)?.classList.add('selected-row');
      const row = body.querySelector(`tr[data-row="${target.excelRow}"]`);
      if (row && container.clientHeight) {
        const containerRect = container.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        const absoluteTop = container.scrollTop + rowRect.top - containerRect.top - container.clientTop;
        const desired = Math.max(0, Math.min(maxScroll, Math.round(absoluteTop - container.clientHeight + VIRTUAL_ROW_HEIGHT * 3)));
        if (Math.abs(desired - container.scrollTop) > 2) {
          container.scrollTop = desired;
          if (state.filteredItems.length > VIRTUAL_THRESHOLD) renderTableBodyWindow(true);
        }
      }
    };
    markTarget();
    requestAnimationFrame(markTarget);
    showToast(`Переход к последней строке заказа: ${target.name || target.sku}`);
    return target;
  }

  function syncTableOrderScrollbar() {
    const container = el('tableScrollContainer'), track = el('tableOrderScrollbar'), thumb = el('tableOrderScrollbarThumb');
    if (!container || !track || !thumb) return;
    const viewportHeight = container.clientHeight;
    const measuredHeight = container.scrollHeight;
    const headHeight = el('itemsTable')?.querySelector('thead')?.getBoundingClientRect().height || 0;
    const footHeight = el('tableFoot')?.getBoundingClientRect().height || 0;
    // Prefer actual scroll geometry, but retain a row-count estimate as a
    // fallback: Chromium/WebView can briefly report a collapsed scrollHeight
    // while the table is laying out or replacing its virtual window.
    const expectedHeight = headHeight + state.filteredItems.length * VIRTUAL_ROW_HEIGHT + footHeight;
    const contentHeight = Math.max(measuredHeight, expectedHeight);
    const scrollRange = Math.max(0, contentHeight - viewportHeight);
    const trackHeight = track.clientHeight || viewportHeight;
    if (scrollRange <= 1 || trackHeight <= 0 || viewportHeight <= 0) {
      track.hidden = true;
      return;
    }
    track.hidden = false;
    // Стрелки вверх/вниз занимают по ~24px + зазоры, вычитаем их из полезной высоты трека
    const ARROW_GAP = 4;
    const ARROW_H = 24;
    const arrowsTotal = 2 * ARROW_H + 2 * ARROW_GAP; // ~56 px
    const usableTrackHeight = Math.max(26, trackHeight - arrowsTotal);
    const thumbHeight = Math.min(usableTrackHeight, Math.max(26, usableTrackHeight * viewportHeight / Math.max(viewportHeight, contentHeight)));
    const thumbTravel = Math.max(0, usableTrackHeight - thumbHeight);
    const thumbTop = scrollRange ? thumbTravel * container.scrollTop / scrollRange : 0;
    thumb.style.height = `${Math.round(thumbHeight)}px`;
    // Отступ от верхней стрелки
    const thumbOffsetTop = ARROW_H + ARROW_GAP;
    thumb.style.top = `${Math.round(thumbOffsetTop + thumbTop)}px`;
    thumb.setAttribute('aria-valuemax', String(Math.round(scrollRange)));
    thumb.setAttribute('aria-valuenow', String(Math.round(container.scrollTop)));
  }

  let tableScrollbarResizeObserver = null;
  let tableScrollbarDrag = null;
  let tableScrollbarLastPointerDownAt = 0;
  let tableScrollbarLastJumpAt = 0;
  function jumpFromTableScrollbarThumb(event) {
    const now = performance.now();
    if (tableScrollbarLastJumpAt && now - tableScrollbarLastJumpAt < 350) return;
    tableScrollbarLastJumpAt = now;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    jumpToLastFilledOrderForSelectedSupplier();
  }

  function handleTableOrderScrollbarDoubleClick(event) { jumpFromTableScrollbarThumb(event); }

  function initTableOrderScrollbar() {
    const container = el('tableScrollContainer'), track = el('tableOrderScrollbar'), thumb = el('tableOrderScrollbarThumb');
    if (!container || !track || !thumb) return;
    track.addEventListener('pointerdown', event => {
      if (event.target === thumb || thumb.contains(event.target) || event.button !== 0) return;
      const trackRect = track.getBoundingClientRect();
      const travel = Math.max(1, track.clientHeight - thumb.offsetHeight);
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      // Вычитаем отступ верхней стрелки из позиции клика по треку
      const arrowOffset = 28; // 24px arrow + 4px gap
      const position = Math.max(0, Math.min(travel, event.clientY - trackRect.top - arrowOffset - thumb.offsetHeight / 2));
      container.scrollTop = Math.round(position / travel * maxScroll);
      syncTableOrderScrollbar();
      event.preventDefault();
    });
    thumb.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.isPrimary === false) return;
      const now = performance.now();
      const isDouble = event.detail >= 2 || (tableScrollbarLastPointerDownAt > 0 && now - tableScrollbarLastPointerDownAt <= 500);
      tableScrollbarLastPointerDownAt = isDouble ? 0 : now;
      if (isDouble) {
        jumpFromTableScrollbarThumb(event);
        return;
      }
      const travel = Math.max(1, track.clientHeight - thumb.offsetHeight);
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      tableScrollbarDrag = { pointerId:event.pointerId, startY:event.clientY, startScroll:container.scrollTop, travel, maxScroll };
      try { thumb.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    });
    thumb.addEventListener('pointermove', event => {
      if (!tableScrollbarDrag || event.pointerId !== tableScrollbarDrag.pointerId) return;
      const drag = tableScrollbarDrag;
      container.scrollTop = Math.round(drag.startScroll + (event.clientY - drag.startY) * drag.maxScroll / drag.travel);
      syncTableOrderScrollbar();
      event.preventDefault();
    });
    const endDrag = event => {
      if (tableScrollbarDrag && (event.pointerId == null || event.pointerId === tableScrollbarDrag.pointerId)) tableScrollbarDrag = null;
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);
    thumb.addEventListener('lostpointercapture', endDrag);
    thumb.addEventListener('dblclick', handleTableOrderScrollbarDoubleClick);
    thumb.addEventListener('keydown', event => {
      const step = event.key === 'ArrowDown' ? VIRTUAL_ROW_HEIGHT : event.key === 'ArrowUp' ? -VIRTUAL_ROW_HEIGHT : event.key === 'PageDown' ? container.clientHeight : event.key === 'PageUp' ? -container.clientHeight : 0;
      if (event.key === 'Home') container.scrollTop = 0;
      else if (event.key === 'End') container.scrollTop = container.scrollHeight;
      else if (step) container.scrollTop += step;
      else return;
      event.preventDefault();
      syncTableOrderScrollbar();
    });
    container.addEventListener('scroll', syncTableOrderScrollbar, {passive:true});
    window.addEventListener('resize', syncTableOrderScrollbar, {passive:true});
    if (typeof window.ResizeObserver === 'function') {
      tableScrollbarResizeObserver = new window.ResizeObserver(syncTableOrderScrollbar);
      tableScrollbarResizeObserver.observe(container);
    }
    const btnUp = el('tableScrollArrowUp');
    const btnDown = el('tableScrollArrowDown');
    if (btnUp && btnDown) {
      const PAGE_STEP = () => Math.max(1, container.clientHeight);
      const updateArrowState = () => {
        const atTop = container.scrollTop <= 0;
        const atBottom = container.scrollTop >= container.scrollHeight - container.clientHeight - 1;
        btnUp.disabled = atTop;
        btnDown.disabled = atBottom;
      };
      btnUp.addEventListener('click', () => {
        container.scrollTop = Math.max(0, container.scrollTop - PAGE_STEP());
        syncTableOrderScrollbar();
      });
      btnDown.addEventListener('click', () => {
        container.scrollTop = Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + PAGE_STEP());
        syncTableOrderScrollbar();
      });
      container.addEventListener('scroll', () => {
        updateArrowState();
      }, { passive: true });
      updateArrowState();
    }
    requestAnimationFrame(syncTableOrderScrollbar);
  }

  function renderTableBodyWindow(force = true) {
    const tbody = el('tableBody');
    const slice = state.filteredItems;
    const total = slice.length;
    if (!tbody) return;
    if (total === 0) { syncTableOrderScrollbar(); return; }

    const scrollContainer = el('tableScrollContainer');
    const scrollBeforeRender = scrollContainer.scrollTop;
    const activeEl = document.activeElement;
    const activeQtyRow = activeEl?.dataset?.qtyRow ? Number(activeEl.dataset.qtyRow) : null;
    const activeFresh = activeEl?.dataset?.freshEdit;
    const activeDirty = activeEl?.dataset?.dirty;
    const activeOrigQty = activeEl?.dataset?.origQty;
    const activeDraft = activeEl?.dataset?.qtyRow ? activeEl.value : null;

    if (total <= VIRTUAL_THRESHOLD) {
      state.vStart = 0;
      state.vEnd = total;
      tbody.innerHTML = slice.map(buildTableRowHTML).join('');
    } else {
      const { start, end } = computeVirtualRange(total);
      if (!force && start >= state.vStart && end <= state.vEnd) {
        return;
      }
      // Smooth wheel scrolling: splice only the delta rows when the rendered
      // structure is intact; fall back to the full rebuild otherwise.
      if (!force && patchVirtualWindow(tbody, slice, start, end)) return;
      // Repaint whenever the requested range extends outside the rendered one.
      // A small upward movement can expose missing rows, especially at scrollTop=0.
      state.vStart = start;
      state.vEnd = end;

      const rowH = VIRTUAL_ROW_HEIGHT;
      const topPx = Math.round(start * rowH);
      const bottomPx = Math.round((total - end) * rowH);

      const fullColspan = state.staryoMode ? 17 : 16;
      const parts = [];
      if (topPx > 0) {
        parts.push(`<tr class="virtual-spacer" aria-hidden="true"><td colspan="${fullColspan}" style="height:${topPx}px"></td></tr>`);
      }
      for (let i = start; i < end; i++) {
        parts.push(buildTableRowHTML(slice[i], i));
      }
      if (bottomPx > 0) {
        parts.push(`<tr class="virtual-spacer" aria-hidden="true"><td colspan="${fullColspan}" style="height:${bottomPx}px"></td></tr>`);
      }
      tbody.innerHTML = parts.join('');
    }

    if (activeQtyRow != null) {
      const nextInp = tbody.querySelector(`input[data-qty-row="${activeQtyRow}"]`);
      if (nextInp) {
        if (force) nextInp.focus({ preventScroll: true });
        if (activeOrigQty != null) nextInp.dataset.origQty = activeOrigQty;
        if (activeDirty === '1') nextInp.dataset.dirty = '1';
        if (activeFresh === '0' && activeDraft !== null) {
          nextInp.value = activeDraft;
          nextInp.dataset.freshEdit = '0';
          nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
        } else if (force) {
          nextInp.select();
        }
      }
    }
    if (scrollContainer.scrollTop !== scrollBeforeRender) scrollContainer.scrollTop = scrollBeforeRender;
    syncTableOrderScrollbar();
  }

  // Property acknowledgements must not rebuild tbody: native scroll anchoring and
  // virtual row-height measurements can otherwise move the viewport after layout.
  function patchVisiblePropertyRows() {
    const rows = [...el('tableBody').querySelectorAll('tr[data-row]')];
    if (!rows.length) return false;
    const indices = new Map(state.filteredItems.map((it, index) => [it.excelRow, index]));
    const start = indices.get(Number(rows[0].dataset.row));
    if (start == null || rows.some((row, i) => indices.get(Number(row.dataset.row)) !== start + i)) return false;
    if (state.filteredItems.length <= VIRTUAL_THRESHOLD && rows.length !== state.filteredItems.length) return false;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], item = state.filteredItems[start + i];
      const template = document.createElement('tbody');
      template.innerHTML = buildTableRowHTML(item, start + i);
      const updated = template.firstElementChild;
      row.className = updated.className;
      [...row.cells].forEach((cell, index) => {
        const next = updated.cells[index];
        if (cell.classList.contains('plus-cell')) {
          const checkbox = cell.querySelector('[data-plus-row]');
          const replacement = next.querySelector('[data-plus-row]');
          checkbox.checked = replacement.checked;
          checkbox.className = replacement.className;
        } else if (cell.classList.contains('order-cell')) {
          const input = cell.querySelector('[data-qty-row]');
          const replacement = next.querySelector('[data-qty-row]');
          if (document.activeElement !== input || input.dataset.dirty !== '1') input.value = replacement.value;
          input.className = replacement.className;
        } else if (cell.innerHTML !== next.innerHTML) {
          cell.innerHTML = next.innerHTML;
        }
      });
    }
    state.vStart = start;
    state.vEnd = start + rows.length;
    return true;
  }

  function renderTable() {
    const tbody = el('tableBody');
    const slice = state.filteredItems;
    const prevScrollY = el('tableScrollContainer').scrollTop;

    syncExcelHeaders();
    renderTableFooter();

    if (slice.length === 0) {
      const fullColspan = state.staryoMode ? 17 : 16;
      state.vStart = 0;
      state.vEnd = 0;
      tbody.innerHTML = `<tr><td colspan="${fullColspan}" style="text-align:center;padding:32px;color:var(--text-muted)">По заданным условиям фильтрации позиций не найдено</td></tr>`;
      syncTableOrderScrollbar();
      return;
    }

    if (!propertyRowOrder || !patchVisiblePropertyRows()) renderTableBodyWindow(true);

    el('tableScrollContainer').scrollTop = prevScrollY;
  }

  let chartHtmlCache=new Map();
  let activePopoverRow = null;

  function renderThreeYearSalesChart(rep, it) {
    const allPeriods = rep?.periods || [];
    const salesArr = it?.monthlySales || [];
    const count = Math.min(36, allPeriods.length);
    const startIdx = Math.max(0, allPeriods.length - count);
    const slicePeriods = allPeriods.slice(startIdx);
    const sliceSales = slicePeriods.map((_, i) => Math.max(0, Number(salesArr[startIdx + i]) || 0));

    const sumWindow = (from, to) => sliceSales.slice(from, to).reduce((a, b) => a + b, 0);
    const n = sliceSales.length;
    const y1Sum = sumWindow(0, Math.max(0, n - 24));
    const y2Sum = sumWindow(Math.max(0, n - 24), Math.max(0, n - 12));
    const y3Sum = sumWindow(Math.max(0, n - 12), n);
    const total3Y = sliceSales.reduce((a, b) => a + b, 0);

    const W = 520;
    const H = 186;
    const padL = 36;
    const padR = 10;
    const padT = 24;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(0, ...sliceSales);
    const yScaleMax = maxVal > 0 ? maxVal * 1.16 : 10;
    const step = n > 0 ? plotW / n : plotW;
    const barW = Math.max(5, Math.min(11, step * 0.68));

    const yPos = (val) => padT + plotH - (val / yScaleMax) * plotH;

    let gridSVG = '';
    const ticks = maxVal > 0 ? [0, Math.round(maxVal / 2), Math.round(maxVal)] : [0];
    ticks.forEach((tv) => {
      const y = yPos(tv).toFixed(1);
      gridSVG += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="${tv === 0 ? 'none' : '3,3'}" />`;
      gridSVG += `<text x="${padL - 5}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--text-muted)">${fmtInt(tv)}</text>`;
    });

    let yearLinesSVG = '';
    // Разбивка по годам: чередующиеся фоновые полосы, чёткие разделители
    // и подпись года по центру своего блока месяцев.
    const yearBlocks = [];
    slicePeriods.forEach((p, idx) => {
      const last = yearBlocks[yearBlocks.length - 1];
      if (last && last.year === p.year) last.end = idx;
      else yearBlocks.push({ year: p.year, start: idx, end: idx });
    });
    yearBlocks.forEach((blk, k) => {
      const bx0 = padL + blk.start * step;
      const bx1 = padL + (blk.end + 1) * step;
      if (k % 2 === 1) {
        yearLinesSVG += `<rect class="rcp-yband" x="${bx0.toFixed(1)}" y="${padT}" width="${(bx1 - bx0).toFixed(1)}" height="${plotH}" />`;
      }
      if (k > 0) {
        yearLinesSVG += `<line x1="${bx0.toFixed(1)}" y1="${padT - 12}" x2="${bx0.toFixed(1)}" y2="${padT + plotH}" stroke="var(--border-strong)" stroke-width="1.4" />`;
      }
      const midX = Math.max(padL + 12, Math.min(W - padR - 12, (bx0 + bx1) / 2));
      yearLinesSVG += `<text x="${midX.toFixed(1)}" y="${padT - 5}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--text)">${blk.year}</text>`;
    });

    // Вертикальная линия для каждого месяца — шкала читается даже при 36 столбцах.
    let monthLinesSVG = '';
    slicePeriods.forEach((p, idx) => {
      const cx = padL + idx * step + step / 2;
      monthLinesSVG += `<line class="rcp-mline" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + plotH}" />`;
    });

    let barsSVG = '';
    slicePeriods.forEach((p, idx) => {
      const val = sliceSales[idx];
      const cx = padL + idx * step + step / 2;
      const bx = cx - barW / 2;
      const bh = val > 0 ? Math.max(2.5, (val / yScaleMax) * plotH) : 0;
      const by = padT + plotH - bh;

      const barColor = idx >= n - 12 ? '#10b981' : (idx >= n - 24 ? '#3b82f6' : '#93c5fd');
      if (bh > 0) {
        barsSVG += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${barColor}" />`;
        barsSVG += `<text x="${cx.toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--text)">${fmtInt(val)}</text>`;
      }
      const mm = String(p.month).padStart(2, '0');
      barsSVG += `<text x="${cx.toFixed(1)}" y="${padT + plotH + 13}" text-anchor="middle" font-size="8.5" fill="var(--text-muted)">${mm}</text>`;
    });

    const emptyNotice = maxVal === 0
      ? `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + plotH / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-muted)">За последние 3 года продаж не было (0 шт.)</text>`
      : '';

    const segNum = Number(state.comparison?.get(it.excelRow)?.currentRating ?? it.salesSegment) || 0;
    const firstLbl = slicePeriods[0]?.label || '';
    const lastLbl = slicePeriods[slicePeriods.length - 1]?.label || '';
    const skuPart = it.sku ? ` • Арт. ${esc(it.sku)}` : '';

    return `
      <div class="rcp-header">
        <div class="rcp-title-wrap">
          <span class="seg-pill seg-${segNum}">${segNum}</span>
          <span class="rcp-item-name">${esc(it.name)}${skuPart}</span>
        </div>
        <span class="rcp-period-tag" title="График продаж за 3 года (${esc(firstLbl)} — ${esc(lastLbl)})">3 года: ${esc(String(slicePeriods[0]?.month||'').padStart(2,'0'))}.${esc(slicePeriods[0]?.year||'')}–${esc(String(slicePeriods[n-1]?.month||'').padStart(2,'0'))}.${esc(slicePeriods[n-1]?.year||'')}</span>
      </div>
      <div class="rcp-summary">
        <span>Всего: <strong>${fmtInt(total3Y)} шт.</strong></span>
        <span><i class="rcp-dot" style="background:#93c5fd"></i>1-й: <strong>${fmtInt(y1Sum)} шт.</strong></span>
        <span><i class="rcp-dot" style="background:#3b82f6"></i>2-й: <strong>${fmtInt(y2Sum)} шт.</strong></span>
        <span><i class="rcp-dot" style="background:#10b981"></i>12 мес.: <strong>${fmtInt(y3Sum)} шт.</strong></span>
        <span>Ост.: <strong>${fmtStock(it.closingStock)} шт.</strong></span>
      </div>
      <svg class="rcp-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        ${gridSVG}
        ${yearLinesSVG}
        ${monthLinesSVG}
        ${barsSVG}
        ${emptyNotice}
      </svg>
    `;
  }

  let stockPopoverPinnedRow=null,stockPopoverHideTimer=null;
  function cancelStockPopoverHide(){clearTimeout(stockPopoverHideTimer);stockPopoverHideTimer=null;}
  function scheduleStockPopoverHide(){
    cancelStockPopoverHide();
    if(stockPopoverPinnedRow===null)stockPopoverHideTimer=setTimeout(hideWarehouseStock,300);
  }
  function hideWarehouseStock(){
    cancelStockPopoverHide();stockPopoverPinnedRow=null;
    const pop=el('warehouseStockPopover');
    if(pop){pop.classList.add('hidden');pop.setAttribute('aria-hidden','true');}
  }
  const stockWordAliases=new Map([
    ['силикон','силикон'],['силик','силикон'],['силиконовый','силикон'],['силиконовая','силикон'],
    ['ун','универсальный'],['унив','универсальный'],['универс','универсальный'],['универсальный','универсальный'],['универсальная','универсальный'],
    ['бел','белый'],['белый','белый'],['белая','белый'],['белое','белый'],
    ['прозр','прозрачный'],['прозрачный','прозрачный'],['черн','черный'],['черный','черный'],
    ['санит','санитарный'],['санитарный','санитарный'],['нейтр','нейтральный'],['нейтральный','нейтральный']
  ]);
  const stockIgnoredWords=new Set(['и','в','на','с','из','по','от','для','без','мл','л','мм','см','м','г','кг','шт']);
  function stockNameSignature(value){
    const normalized=String(value||'').normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/[×х]/g,'x').replace(/(\d),(?=\d)/g,'$1.');
    // Ignore alphabetic Latin words (brands, etc.), not mixed model codes or dimensions.
    const parts=(normalized.match(/[\p{L}\p{N}]+(?:[.]\d+)?/gu)||[]).filter(word=>!/^[a-z]+$/.test(word)).map(word=>stockWordAliases.get(word)||word).filter(word=>!stockIgnoredWords.has(word));
    return {name:[...new Set(parts)].sort().join(' '),tokens:new Set(parts.filter(word=>!/^\d/.test(word)))};
  }
  function stockNameScore(a,b){
    if(!a.name || !b.name)return 0;if(a.name===b.name)return 100;
    // Order-independent textual overlap. Volumes and dimensions remain visible
    // but are not a prerequisite for finding a possible alternative product.
    const remaining=new Set(b.tokens);let overlap=0;
    for(const token of a.tokens)if(remaining.delete(token))overlap++;
    for(const token of a.tokens){
      if(b.tokens.has(token))continue;
      const match=[...remaining].find(other=>Math.min(token.length,other.length)>=4 && (token.startsWith(other)||other.startsWith(token)));
      if(match){remaining.delete(match);overlap+=0.9;}
    }
    return Math.min(99,Math.round(200*overlap/Math.max(1,a.tokens.size+b.tokens.size)));
  }
  function syncStockSearchControls(){
    el('stockSimilarityPercent').value=String(state.stockSimilarityPercent);
    const button=el('btnStockSearchMode'),same=state.stockSearchMode==='similar';
    const off=el('btnStockHintsOff');off.setAttribute('aria-pressed',String(state.stockHintsDisabled));off.title=state.stockHintsDisabled?'Включить подсказки':'Отключить подсказки';off.setAttribute('aria-label',off.title);
    button.disabled=state.stockHintsDisabled;
    button.parentElement.classList.toggle('stock-hints-disabled',state.stockHintsDisabled);
    button.textContent=same?'Похожий товар':'Другой склад';button.setAttribute('aria-pressed',String(same));
    if(state.stockHintsDisabled){button.title='Подсказки отключены. Для включения нажмите зелёный квадратик справа.';return;}
    button.title=same?'Похожие товары на текущем складе. Нажмите для поиска на других складах.':'Такой же или похожий товар на других складах. Нажмите для поиска на текущем складе.';
  }
  function showWarehouseStock(anchor){
    if(state.stockHintsDisabled){hideWarehouseStock();return;}
    const it=state.rowMap.get(Number(anchor.dataset.stockRow));if(!it)return;
    const same=state.stockSearchMode==='similar',signature=stockNameSignature(it.name),key=stockProductKey(it),warehouse=it.warehouse||'';
    const matches=[];
    for(const candidate of state.stockSearchProducts){
      const other=candidate.item,otherWarehouse=other.warehouse||'',sameProduct=stockProductKey(other)===key;
      if(same ? otherWarehouse!==warehouse || sameProduct : otherWarehouse===warehouse)continue;
      // Similar alternatives must be current working items, not reference marks.
      // Read live flags here so a changed checkbox takes effect without reindexing.
      if(same && !(candidate.stock>0))continue;
      if(same && (state.staryoRows.has(other.excelRow) || nomenclatureProperties[propertyKey(other)]===true))continue;
      const score=sameProduct?100:stockNameScore(signature,candidate.signature);
      if(score>=state.stockSimilarityPercent)matches.push({...candidate,score});
    }
    matches.sort((a,b)=>b.score-a.score || b.stock-a.stock || String(a.item.name).localeCompare(String(b.item.name),'ru'));
    const pop=el('warehouseStockPopover'),limit=50;
    pop.innerHTML=`<strong>${same?'Похожие товары на этом складе':'Такой же или похожий товар на других складах'}</strong><div>${esc(it.name)}</div><div class="stock-match-note">Сходство названий не гарантирует взаимозаменяемость</div>`+
      (matches.length ? `<table><thead><tr><th>Товар</th><th>Остаток</th></tr></thead><tbody>${matches.slice(0,limit).map(({item,stock})=>`<tr><td>${esc(item.name)}<small>${esc(item.sku||'Без артикула')}</small></td><td>${fmtNum(stock,2)} шт.</td></tr>`).join('')}</tbody></table>${matches.length>limit?`<div>Показано ${limit} из ${matches.length}. Уточните поиск полем совпадения.</div>`:''}` : '<p>Совпадений с заданным процентом не найдено</p>');
    pop.classList.remove('hidden');pop.setAttribute('aria-hidden','false');
    const viewport=window.visualViewport;
    const bounds={left:(viewport?.offsetLeft||0)+8,top:(viewport?.offsetTop||0)+8,width:Math.max(1,(viewport?.width||window.innerWidth)-16),height:Math.max(1,(viewport?.height||window.innerHeight)-16)};
    const rect=anchor.getBoundingClientRect();
    const leftSpace=rect.left-bounds.left-8;
    const desiredWidth=Math.min(480,bounds.width,leftSpace>=180?leftSpace:bounds.width);
    pop.style.boxSizing='border-box';pop.style.width=`${desiredWidth}px`;pop.style.maxWidth=`${bounds.width}px`;pop.style.maxHeight=`${bounds.height}px`;
    const width=pop.offsetWidth||desiredWidth,height=Math.min(pop.offsetHeight||160,bounds.height);
    pop.dataset.placement='left';
    pop.style.left=`${Math.max(bounds.left,Math.min(rect.left-width-8,bounds.left+bounds.width-width))}px`;
    pop.style.top=`${Math.max(bounds.top,Math.min(rect.top,bounds.top+bounds.height-height))}px`;

  }

  function showRatingChartPopover(anchorEl, excelRow) {
    const pop = el('ratingChartPopover');
    if (!pop || !state.report) return;
    const item = state.rowMap.get(excelRow) || state.report.items.find((x) => x.excelRow === excelRow);
    if (!item) return;

    if (activePopoverRow !== excelRow) {
      let cached = chartHtmlCache.get(excelRow);
      if (!cached || cached.item !== item) {
        cached = { item, html: renderThreeYearSalesChart(state.report, item) };
        if (chartHtmlCache.size > 6) chartHtmlCache.delete(chartHtmlCache.keys().next().value);
        chartHtmlCache.set(excelRow, cached);
      }
      pop.innerHTML = cached.html;
      activePopoverRow = excelRow;
    }
    pop.classList.remove('hidden');

    const pillEl = anchorEl.classList.contains('seg-pill')
      ? anchorEl
      : (anchorEl.querySelector('.seg-pill') || anchorEl);
    const rect = pillEl.getBoundingClientRect();

    // Prefer above the rating, centred horizontally; clamp to the viewport.
    const width=Math.min(548,Math.max(1,window.innerWidth-16));
    pop.style.width=`${width}px`;
    const centerX=rect.left+rect.width/2;
    const left=Math.max(8,Math.min(centerX-width/2,window.innerWidth-width-8));
    pop.style.left=`${left}px`;
    const popH=pop.offsetHeight||220;
    const above=rect.top-popH-10;
    const below=above<8;
    const top=below ? Math.max(8,Math.min(rect.bottom+10,window.innerHeight-popH-8)) : above;
    pop.style.top=`${top}px`;
    pop.classList.toggle('rcp-below',below);
    pop.style.setProperty('--arrow-left',`${Math.max(12,Math.min(centerX-left,width-12))}px`);
    pop.setAttribute('aria-hidden','false');
  }

  function hideRatingChartPopover() {
    const pop = el('ratingChartPopover');
    if (!pop) return;
    pop.classList.add('hidden');
    pop.setAttribute('aria-hidden','true');
    activePopoverRow = null;
  }

  // Б78: пометки «Отправлено» — сервер сверяет отпечаток текущего заказа
  // с отправленным; изменился заказ — пометки в ответе нет (снялась).
  async function refreshMailSentMarks() {
    try {
      const data = await apiGet('api/orders/sent-marks');
      const next = {};
      for (const m of data.sent || []) next[m.key] = { sentAt: m.sentAt, to: m.to };
      if (JSON.stringify(next) === JSON.stringify(state.mailSentMarks)) return;
      state.mailSentMarks = next;
      if (state.report) renderSuppliersView(state.report);
    } catch (_) { /* Нет сети/данных — пометки просто не показываем. */ }
  }

  function renderSuppliersView(rep) {
    state.pendingSuppliersRender=false;
    // Считаем сводки по складам строго по поставщикам с установленной галочкой
    const whCheckedStats = new Map();
    for (const w of rep.warehouses) {
      whCheckedStats.set(w.warehouse, { orderItems: 0, totalOrderQty: 0, totalOrderCost: 0, totalRetailVal: 0 });
    }
    for (const s of rep.suppliers) {
      if (!isSupplierChecked(s.supplier) || s.orderItems <= 0) continue;
      const ws = whCheckedStats.get(s.warehouse);
      if (ws) {
        ws.orderItems += Number(s.orderItems) || 0;
        ws.totalOrderQty += Number(s.totalOrderQty) || 0;
        ws.totalOrderCost = Math.round((ws.totalOrderCost + (Number(s.totalOrderCost) || 0)) * 100) / 100;
        ws.totalRetailVal = Math.round((ws.totalRetailVal + (Number(s.totalRetailVal) || 0)) * 100) / 100;
      }
    }

    el('warehousesContainer').innerHTML = rep.warehouses.filter(w=>warehouseIsActive(w.warehouse)).map((w) => {
      const ws = whCheckedStats.get(w.warehouse) || { orderItems: 0, totalOrderQty: 0, totalOrderCost: 0, totalRetailVal: 0 };
      return `
      <div class="card-block">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
          <div>
            <h3>${esc(w.warehouse)}</h3>
            <p class="muted" style="margin-bottom:8px">Всего: ${fmtInt(w.totalItems)} SKU • 0 остаток: ${fmtInt(w.zeroStockItems)} • Неликвидов: ${fmtInt(w.overstockItems)} (${fmtMoney(w.overstockCost)} р.)</p>
          </div>
          ${ws.orderItems > 0 ? `<a class="btn btn-secondary btn-sm" href="api/export/orders?warehouse=${encodeURIComponent(w.warehouse)}" style="text-decoration:none">
            Отчёт склада (.xlsx)
          </a>` : ''}
        </div>
        <div style="display:flex;gap:24px;flex-wrap:wrap;margin-top:4px">
          <div><span class="field-hint">Позиций к закупке</span><div style="font-size:18px;font-weight:700">${fmtInt(ws.orderItems)} SKU</div></div>
          <div><span class="field-hint">Единиц товара</span><div style="font-size:18px;font-weight:700;color:var(--primary)">${fmtInt(ws.totalOrderQty)} ед.</div></div>
          <div><span class="field-hint">Сумма закупки</span><div style="font-size:18px;font-weight:700">${fmtMoney(ws.totalOrderCost)} руб.</div></div>
        </div>
      </div>
    `;
    }).join('');

    el('suppliersBody').innerHTML = rep.suppliers.filter(s=>warehouseIsActive(s.warehouse)).map((s) => {
      const isChecked = isSupplierChecked(s.supplier);
      const isReadyToSend = isChecked && s.orderItems > 0;
      const orderQs = new URLSearchParams();
      orderQs.set('warehouse', s.warehouse||'');
      if (s.supplier) orderQs.set('supplier', s.supplier);
      const extKey=`${encodeURIComponent(s.warehouse||'')}|${encodeURIComponent(normalizeSupName(s.supplier))}`;
      const isExtended = state.extendedOrderSuppliers.has(extKey);
      if (isExtended) orderQs.set('extended', '1');
      const orderHref = `api/export/supplier-order?${orderQs.toString()}`;
      const orderFileName = formatOrderFileName(s.warehouse, s.supplier);

      const statusBadge = !isChecked
        ? `<span class="badge" style="color:var(--text-muted)">Не отмечен</span>`
        : s.orderItems === 0
          ? `<span class="badge" style="color:var(--text-muted)">Нет потребности</span>`
          : `<span class="badge badge-green">Готов к отправке</span>`;

      return `<tr>
        <td class="wh-cell" title="${esc(s.warehouse)}">${esc(s.warehouse)}</td>
        <td>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
            <input type="checkbox" class="supplier-dd-check" data-sup-row-check="${esc(s.supplier)}" ${isChecked ? 'checked' : ''} />
            <strong>${esc(s.supplier)}</strong>
          </label>
        </td>
        <td class="num-col">${fmtInt(s.totalItems)}</td>
        <td class="num-col">${fmtInt(s.orderItems)}</td>
        <td class="num-col" style="font-weight:700;color:var(--primary)">${fmtInt(s.totalOrderQty)}</td>
        <td class="num-col" style="font-weight:700">${fmtMoney(s.totalOrderCost)} руб.</td>
        <td class="center-col">${statusBadge}</td>
        <td class="right-col" style="white-space:nowrap">
          <button class="btn btn-ghost btn-sm" data-filter-sup="${esc(s.supplier)}" data-filter-wh="${esc(s.warehouse || '')}">Предварительный просмотр</button>
        </td>
        <td class="center-col">
          <input type="checkbox" data-ext-order="${esc(extKey)}" ${isExtended ? 'checked' : ''} title="Отмечено — заказ выгружается в текущем формате со столбцами «Продажи» и «Остаток»; без отметки столбцы 5 и 6 в файл заказа не попадают" aria-label="Расширенный заказ: ${esc(s.supplier)}" />
        </td>
        <td class="right-col" style="white-space:nowrap">
          ${isReadyToSend ? `<a class="btn btn-secondary btn-sm" href="${esc(orderHref)}" download="${esc(orderFileName)}" title="Скачать заказ: ${esc(orderFileName)}" style="text-decoration:none">Заказ</a>` : ''}
        </td>
        <td class="right-col" style="white-space:nowrap">
          ${isReadyToSend ? (() => { const mailKey = `${(s.supplier || '').trim()}|${(s.warehouse || '').trim()}`; const sentMark = state.mailSentMarks[mailKey]; return `<button type="button" class="btn btn-secondary btn-sm${sentMark ? ' mail-sent' : ''}" data-mail-sup="${esc(s.supplier)}" data-mail-wh="${esc(s.warehouse || '')}" data-mail-ext="${isExtended ? '1' : ''}" title="${sentMark ? `Отправлено ${esc(sentMark.sentAt)} на ${esc(sentMark.to)}. Если заказ изменится, пометка снимется автоматически` : 'Отправить этот же заказ по электронной почте'}">Почта${sentMark ? ' ✓' : ''}</button>`; })() : ''}
        </td>
        <td class="right-col" style="white-space:nowrap">
          <button type="button" class="btn btn-ghost btn-sm" data-supplier-order-clear="1" data-clear-sup="${esc(s.supplier)}" data-clear-wh="${esc(s.warehouse || '')}" title="Очистить заказ только этого поставщика на этом складе">Очистить</button>
        </td>
      </tr>`;
    }).join('');

    let sumSupTotalSKU = 0;
    let sumSupOrderSKU = 0;
    let sumSupOrderUnits = 0;
    let sumSupOrderCost = 0;
    for (const s of rep.suppliers) {
      if(!warehouseIsActive(s.warehouse))continue;
      sumSupTotalSKU += Number(s.totalItems) || 0;
      if (!isSupplierChecked(s.supplier)) continue;
      sumSupOrderSKU += Number(s.orderItems) || 0;
      sumSupOrderUnits += Number(s.totalOrderQty) || 0;
      sumSupOrderCost += Number(s.totalOrderCost) || 0;
    }
    const supFoot = el('suppliersFoot');
    if (supFoot) {
      supFoot.innerHTML = `<tr>
        <td colspan="2" style="text-align:right;color:var(--text-muted)">Итого по отмеченным поставщикам:</td>
        <td class="num-col">${fmtInt(sumSupTotalSKU)}</td>
        <td class="num-col">${fmtInt(sumSupOrderSKU)}</td>
        <td class="num-col" style="color:var(--primary)">${fmtInt(sumSupOrderUnits)}</td>
        <td class="num-col">${fmtMoney(Math.round(sumSupOrderCost * 100) / 100)} руб.</td>
        <td colspan="6"></td>
      </tr>`;
    }
  }

  async function clearSupplierOrderOnWarehouse(supplier, warehouse, button, epoch=state.clientEpoch) {
    try {
      if (epoch !== state.clientEpoch) return;
      if (state.pendingOverrides.size || document.querySelector('input[data-qty-row][data-dirty="1"]')) {
        if (!await flushQtyEdits()) throw new Error('Дождитесь сохранения введённого количества и повторите');
      }
      if (button) button.disabled = true;
      await paramsInFlight.catch(() => {});
      if (epoch !== state.clientEpoch) return;
      const env = await apiPost('api/orders/fill', { supplier, warehouse, clear: true });
      if (epoch !== state.clientEpoch) return;
      for (const it of state.report?.items || []) {
        if (normalizeSupName(it.supplier) !== supplier || (it.warehouse || '') !== warehouse) continue;
        delete state.autoFilledQuantities[it.excelRow];
        state.orderTransferRows.delete(it.excelRow);
        state.highlightedOrderRows.delete(it.excelRow);
      }
      for (const key of state.filledOrderScopes) {
        try {
          const pair = JSON.parse(key);
          if (pair[0] === supplier && pair[1] === warehouse) state.filledOrderScopes.delete(key);
        } catch (_) {}
      }
      if (excelMenu) closeExcelFilter();
      // applyEnvelope уже пересчитывает отчёт, фильтры, KPI и обе таблицы;
      // второй refreshExcelTable здесь только повторял те же полные проходы.
      applyEnvelope(env);
      showToast('Заказ поставщика очищен');
    } catch (err) {
      showToast(err.message);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function renderOverstockView(rep) {
    if (!rep) return;
    const allOver = rep.items
      .filter((it) => it.isOverstock && (!state.sales12Only || Number(it.sumSalesLast12M) > 0) && (!state.unmarkedOnly || !state.staryoRows.has(it.excelRow)))
      .sort((a, b) => b.overstockValue - a.overstockValue);

    const setSelectOptions = (selectEl, items, defaultLabel, formatter) => {
      const prev = selectEl.value;
      selectEl.innerHTML = `<option value="">${esc(defaultLabel)}</option>` +
        items.map((item) => {
          const val = typeof item === 'string' ? item : item.value;
          const label = formatter ? formatter(item) : val;
          return `<option value="${esc(val)}">${esc(label)}</option>`;
        }).join('');
      if ([...selectEl.options].some((o) => o.value === prev)) {
        selectEl.value = prev;
      } else {
        selectEl.value = '';
      }
    };

    const whAgg = new Map();
    const supAgg = new Map();
    for (const it of allOver) {
      const whName = it.warehouse || '';
      if (whName) {
        const w = whAgg.get(whName) || { value: whName, warehouse: whName, count: 0, frozen: 0 };
        w.count += 1;
        w.frozen += it.overstockValue;
        whAgg.set(whName, w);
      }
      const sName = it.supplier || '(Поставщик не указан)';
      const s = supAgg.get(sName) || { value: sName, supplier: sName, count: 0, frozen: 0 };
      s.count += 1;
      s.frozen += it.overstockValue;
      supAgg.set(sName, s);
    }

    setSelectOptions(
      el('ovFltWarehouse'),
      [...whAgg.values()].sort((a, b) => b.frozen - a.frozen || ruCollator.compare(a.warehouse, b.warehouse)),
      'Все склады',
      (w) => `${w.warehouse} (${w.count})`
    );
    setSelectOptions(
      el('ovFltSupplier'),
      [...supAgg.values()].sort((a, b) => b.frozen - a.frozen || ruCollator.compare(a.supplier, b.supplier)),
      'Все поставщики',
      (s) => `${s.supplier} — ${fmtMoney(s.frozen)} р. (${s.count})`
    );

    const selWh = el('ovFltWarehouse').value;
    const selSup = el('ovFltSupplier').value;

    const nameCandidates = new Set();
    for (const it of allOver) {
      if (selWh && it.warehouse !== selWh) continue;
      const sName = it.supplier || '(Поставщик не указан)';
      if (selSup && sName !== selSup) continue;
      if (it.name) nameCandidates.add(it.name);
      if (nameCandidates.size >= 1500) break;
    }
    setSelectOptions(
      el('ovFltName'),
      [...nameCandidates].sort((a, b) => ruCollator.compare(a, b)),
      'Вся номенклатура'
    );

    const selName = el('ovFltName').value;
    const selRating = el('ovFltRating')?.value ?? '';
    const selRatingNum = selRating !== '' ? Number(selRating) : null;
    const searchQ = el('ovInpSearch').value.trim().toLowerCase();
    const hasActiveFilter = Boolean(selWh || selSup || selName || selRating !== '' || searchQ);
    el('btnResetOverstockFilters').classList.toggle('hidden', !hasActiveFilter);

    const over = allOver.filter((it) => {
      if (selWh && it.warehouse !== selWh) return false;
      const sName = it._supNorm || it.supplier || '(Поставщик не указан)';
      if (selSup && sName !== selSup) return false;
      if (selName && it.name !== selName) return false;
      if (selRating !== '' && it.salesSegment !== selRatingNum && String(it.salesSegment) !== selRating && it.salesSegmentLabel !== selRating) {
        return false;
      }
      if (searchQ) {
        const hay = it._ovSearchLC || `${it.name} ${it.sku} ${it.group} ${it.supplier} ${it.warehouse}`.toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return true;
    });

    const ovKey = state.ovSortKey || 'overstockValue';
    const ovMult = state.ovSortDir === 'asc' ? 1 : -1;
    over.sort((a, b) => {
      const va = a[ovKey];
      const vb = b[ovKey];
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * ovMult;
        return a.excelRow - b.excelRow;
      }
      return ruCollator.compare(String(va ?? ''), String(vb ?? '')) * ovMult;
    });

    state.overstockExportRows = over.map(it=>it.excelRow);
    const filteredFrozen = over.reduce((acc, it) => acc + (Number(it.overstockValue) || 0), 0);
    const totalHint = hasActiveFilter
      ? ` (всего по ведомости: ${fmtInt(allOver.length)} поз. на ${fmtMoney(rep.overstockFrozenCost)} руб.)`
      : '';
    const visibleOver = state.overstockLimit > 0 ? over.slice(0, state.overstockLimit) : over;
    const remainingOver = over.length - visibleOver.length;

    const ovContainer = el('overstockContainer');
    ovContainer.innerHTML = `
      <h3>Радар замороженного капитала и неликвидов (&gt; 365 дней продаж или 0 продаж за 12 мес.)</h3>
      <p class="muted">Выявлено <strong>${fmtInt(over.length)} позиций</strong> со сверхнормативным запасом на сумму <strong style="color:var(--warn)">${fmtMoney(filteredFrozen)} руб.</strong>${totalHint} (в закупочных ценах сверх годовой потребности). Рекомендуется промо-выкладка, скидка или межскладской обмен.</p>
      <div class="table-scroll">
        <table class="data-table" id="overstockTable">
          <thead>
            <tr>
              <th data-ov-sort="warehouse" class="wh-col">Склад</th>
              <th data-ov-sort="group" class="grp-col">Группа</th>
              <th data-ov-sort="sku">Артикул</th>
              <th data-ov-sort="name" class="col-name">Номенклатура</th>
              <th data-ov-sort="salesSegment" class="seg-col" title="Рейтинг: 5-Высокий, 4-Выше среднего, 3-Средний, 2-Ниже среднего, 1-Низкий, 0-Нет продаж (продажи отсутствуют за окно рейтинга (Конфигурация))">Рейтинг</th>
              <th data-ov-sort="supplier">Поставщик</th>
              <th data-ov-sort="sumSalesLast12M" class="num-col col-5digits">Продажи</th>
              <th data-ov-sort="closingStock" class="num-col col-5digits">Остаток</th>
              <th data-ov-sort="purchasePrice" class="num-col">Цена</th>
              <th data-ov-sort="retailPrice" class="num-col">Розница</th>
              <th data-ov-sort="overstockValue" class="num-col">Заморожено сверх года</th>
            </tr>
          </thead>
          <tbody>
            ${visibleOver.length === 0
              ? '<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--text-muted)">По выбранным фильтрам позиций не найдено</td></tr>'
              : visibleOver.map((it) => {
                const segNum = Number(it.salesSegment) || 0;
                return `<tr data-jump-row="${it.excelRow}">
              <td class="wh-cell" title="${esc(it.warehouse)}">${esc(it.warehouse)}</td>
              <td class="grp-cell" title="${esc(it.group)}">${esc(it.group)}</td>
              <td class="sku-cell">${esc(it.sku)}</td>
              <td class="name-cell" data-stock-row="${it.excelRow}" tabindex="0" aria-describedby="warehouseStockPopover">${esc(it.name)}</td>
              <td class="seg-cell" data-rating-row="${it.excelRow}"><span class="seg-pill seg-${segNum}" data-rating-row="${it.excelRow}">${segNum}</span></td>
              <td class="sup-cell" title="${esc(it.supplier)}">${esc(it.supplier || '')}</td>
              <td class="num-col col-5digits">${fmtInt(it.sumSalesLast12M)}</td>
              <td class="num-col col-5digits">${fmtStock(it.closingStock)}</td>
              <td class="num-col">${fmtMoney(it.purchasePrice)}</td>
              <td class="num-col">${fmtRetail(it)}</td>
              <td class="num-col" style="color:var(--warn);font-weight:700">${fmtMoney(it.overstockValue)} руб.</td>
            </tr>`;
              }).join('')}
          </tbody>
        </table>
        ${remainingOver > 0 ? `<div style="margin-top:10px;display:flex;gap:8px;justify-content:center">
          <button type="button" class="btn btn-beige btn-sm" data-overstock-more="500">Показать ещё ${fmtInt(Math.min(500, remainingOver))} из ${fmtInt(remainingOver)}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-overstock-more="all">Показать все (${fmtInt(over.length)})</button>
        </div>` : ''}
      </div>
    `;

    initColumnResizers(ovContainer);
    const ovTable = el('overstockTable');
    const ovSavedWidths = Array.isArray(state.ovColWidths) ? state.ovColWidths : savedColumnWidths.overstockTable;
    if (ovTable && Array.isArray(ovSavedWidths)) {
      const ovThs = [...ovTable.querySelectorAll('thead tr th')];
      if (ovThs.length === ovSavedWidths.length) {
        const colgroup = document.createElement('colgroup');
        ovSavedWidths.forEach((w, idx) => {
          const col = document.createElement('col');
          col.style.width = `${w}px`;
          colgroup.appendChild(col);
          ovThs[idx].style.width = `${w}px`;
        });
        ovTable.insertBefore(colgroup, ovTable.firstChild);
        ovTable.classList.add('table-manual-cols');
        fitTableToViewport(ovTable);
      }
    }
  }

  function collectParamsFromUI() {
    const rawLead = el('inpLeadTime').value.trim();
    const rawSafety = el('inpSafety').value.trim();
    return {
      planStartDate: state.planStartDate || '',
      normalizePartialLast: el('chkNormalizeLast').checked,
      lastMonthDaysElapsed: 0,
      horizonDays: Number(el('inpHorizon').value) || 20,
      leadTimeDays: rawLead === '' ? 4 : Number(rawLead),
      safetyStockPct: rawSafety === '' ? 5 : Number(rawSafety),
      seasonMode: el('selSeasonMode').value,
      ratingWindowMonths: Number(el('selRatingWindow').value) || 6,
      recencyDecay: state.report?.params?.recencyDecay ?? 0.65,
      shrinkageK: 12,
      minDisplayStock: Number(el('selMinDisplay').value) || 0,
      rounding: state.report?.params?.rounding || 'nearest',
      writeZeroValues: el('chkWriteZeros').checked,
      columnHeader: state.report?.params?.columnHeader || 'К закупкам',
      outlierFilter: el('chkOutlierFilter').checked,
      useCrostonZ: el('chkCrostonZ').checked,
      adaptiveSafetySLA: el('chkAdaptiveSLA').checked,
      budgetCap: Number(el('inpBudgetCap').value) || 0,
      minSupplierOrder: Number(el('inpMinSupplier').value) || 0,
      packMultiple: Number(el('selPackMultiple').value) || 1,
    };
  }

  let paramsInFlight=Promise.resolve(),paramsRevision=0;
  // Флаш несохранённых количеств перед автоматическими действиями. Реальная реализация
  // объявлена ниже, рядом с обработкой колонки «Заказ», и регистрируется в qtyEditsFlusher;
  // обёртка ниже доступна всем обработчикам (включая очистку заказа у поставщика).
  let qtyEditsFlusher = null;
  async function flushQtyEdits(budgetMs = 5000) {
    if (qtyEditsFlusher) return qtyEditsFlusher(budgetMs);
    return !state.pendingOverrides.size && !document.querySelector('input[data-qty-row][data-dirty="1"]');
  }
  function scheduleRecalculate() {
    if (isClearingDatabase || !state.report) return;
    clearTimeout(state.debounceTimer);
    renderOrderActionButtons();
    const reqEpoch = state.clientEpoch,revision=++paramsRevision,requestedParams=collectParamsFromUI();
    state.debounceTimer = setTimeout(async () => {
      try {
        if(state.pendingOverrides.size || document.querySelector('input[data-qty-row][data-dirty="1"]')){state.debounceTimer=setTimeout(scheduleRecalculate,150);return;}
        paramsInFlight=paramsInFlight.catch(()=>{}).then(async()=>{
          if(reqEpoch!==state.clientEpoch)return null;
          let env=await apiPost('api/params', requestedParams);
          for(const key of [...state.filledOrderScopes]){
            if(reqEpoch!==state.clientEpoch)return null;
            const [supplier,warehouse]=JSON.parse(key),refreshRows={};
            for(const it of state.report.items)if(normalizeSupName(it.supplier)===supplier && (it.warehouse||'')===warehouse && Object.hasOwn(state.autoFilledQuantities,it.excelRow) && !state.pendingOverrides.has(it.excelRow) && !state.orderTransferRows.has(it.excelRow))refreshRows[it.excelRow]=state.autoFilledQuantities[it.excelRow];
            if(!Object.keys(refreshRows).length)continue;
            env=await apiPost('api/orders/fill',{supplier,warehouse,params:requestedParams,refreshRows});
            if(reqEpoch!==state.clientEpoch)return null;
            for(const it of env.report?.items||[])if(Object.hasOwn(refreshRows,it.excelRow) && state.autoFilledQuantities[it.excelRow]===refreshRows[it.excelRow] && !state.pendingOverrides.has(it.excelRow))state.autoFilledQuantities[it.excelRow]=it.finalOrderQty;
          }
          return env;
        });
        const env = await paramsInFlight;
        if (reqEpoch !== state.clientEpoch || revision!==paramsRevision) return;
        applyEnvelope(env);
      } catch (err) {
        if (err?.name === 'AbortError' || reqEpoch !== state.clientEpoch) return;
        showToast(err.message);
      }
    }, 110);
  }

  function fmtFileSize(bytes) {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} МБ`;
    if (b >= 1024) return `${Math.round(b / 1024)} КБ`;
    return `${b} Б`;
  }

  async function saveDatabase(reason = 'manual') {
    if (!state.report || isClearingDatabase) {
      if (reason === 'manual') {
        showToast('Нет активной ведомости для сохранения');
      }
      return false;
    }
    if (state.isSavingDb) return false;
    const savingRevision=workRevision,savingEpoch=state.clientEpoch;
    state.isSavingDb = true;renderSafetyStatus();
    const btnSave = el('btnSaveDb');
    if (btnSave && reason === 'manual') btnSave.disabled = true;
    try {
      await syncProperties();
      const res = await apiPost('api/db/save', {
        reason,
        pendingOverrides: collectPendingOverridesSnapshot(),
        selectedSuppliers: [...state.checkedSuppliers],
        supplierSelectionActive: true,
        ui: collectUIState(),
      }, { unabortable: reason === 'close' });

      if(savingEpoch!==state.clientEpoch)return false;
      state.savedFileName = res.fileName || state.savedFileName;
      state.lastSavedAt = res.savedAt || state.lastSavedAt;
      state.hasUnsavedChanges = workRevision!==savingRevision || state.clientEpoch!==savingEpoch;
      if (state.report) renderKPIs(state.report);

      if (reason === 'manual') {
        showToast(`Ведомость сохранена: «${res.fileName}»`);
      } else if (reason === 'autosave') {
        showToast(`Автосохранение ведомости: «${res.fileName}»`);
      }
      return true;
    } catch (err) {
      if (err?.name !== 'AbortError') {
        showToast(err.message || 'Ошибка сохранения ведомости');
      }
      return false;
    } finally {
      state.isSavingDb = false;renderSafetyStatus();
      if (btnSave) btnSave.disabled = false;
    }
  }

  async function openSavedDbModal() {
    const modal = el('savedDbModal');
    const listEl = el('savedDbList');
    const hintEl = el('savedDbFolderHint');
    if (!modal || !listEl) return;

    modal.classList.remove('hidden');
    listEl.innerHTML = '<div class="muted" style="padding:12px 4px">Поиск сохранённых ведомостей…</div>';

    try {
      const res = await apiGet('api/db/list');
      const files = Array.isArray(res.files) ? res.files : [];
      if (hintEl && res.saveDir) {
        hintEl.textContent = `Папка автосохранения: ${res.saveDir}`;
      }
      if (files.length === 0) {
        listEl.innerHTML = '<div class="muted" style="padding:14px 4px">В папке пока нет сохранённых ведомостей («Ведомость сохранена, дата.xlsx»). Вы можете выбрать любой сохранённый файл .xlsx с компьютера кнопкой выше.</div>';
        return;
      }
      listEl.innerHTML = files.map((f) => `
        <div class="v4-saved-db-item">
          <div class="v4-saved-db-info">
            <div class="v4-saved-db-name">${esc(f.fileName)}</div>
            <div class="v4-saved-db-meta">
              Сохранено: ${esc(f.savedAt || '—')}${f.warehouseLabel ? ` • Склад: ${esc(f.warehouseLabel)}` : ''} • Размер: ${fmtFileSize(f.sizeBytes)}
            </div>
          </div>
          <div class="v4-saved-db-btns">
            <button type="button" class="btn btn-beige btn-sm" data-load-saved="${esc(f.fileName)}">Загрузить</button>
            <a class="btn btn-secondary btn-sm" href="api/db/download?name=${encodeURIComponent(f.fileName)}" data-dl-saved="1">Скачать .xlsx</a>
          </div>
        </div>
      `).join('');
    } catch (err) {
      listEl.innerHTML = `<div class="muted" style="padding:12px 4px;color:var(--danger)">${esc(err.message)}</div>`;
    }
  }

  function closeSavedDbModal() {
    el('savedDbModal')?.classList.add('hidden');
  }

  async function loadSavedDatabaseByName(fileName) {
    if (!fileName) return;
    try {if(!await inspectWorkbook(null,fileName))return;}catch(err){showToast(err.message);return;}
    const reqEpoch = ++state.clientEpoch;
    abortActiveRequests();
    closeSavedDbModal();
    showToast(`Загрузка сохранённой ведомости «${fileName}»…`);
    try {
      const env = await apiPost('api/db/load', { fileName });
      if (reqEpoch !== state.clientEpoch) return;
      applyEnvelope(env, { restoreSaved: true });
      showToast(`Сохранённая ведомость восстановлена: «${fileName}»`);
    } catch (err) {
      if (err?.name === 'AbortError' || reqEpoch !== state.clientEpoch) return;
      showToast(err.message);
    }
  }

  async function uploadSavedDatabaseFile(file) {
    if (!file) return;
    try {if(!await inspectWorkbook(file))return;}catch(err){showToast(err.message);return;}
    const reqEpoch = ++state.clientEpoch;
    abortActiveRequests();
    closeSavedDbModal();
    const ctrl = new AbortController();
    activeControllers.add(ctrl);
    const fd = new FormData();
    fd.append('file', file);
    showToast(`Восстановление сохранённой ведомости «${file.name}»…`);
    try {
      const res = await fetch('api/db/upload', {
        method: 'POST',
        cache: 'no-store',
        body: fd,
        signal: ctrl.signal,
      });
      const env = await res.json();
      if (!res.ok) throw new Error(env.error || 'Ошибка загрузки сохранённой ведомости');
      if (reqEpoch !== state.clientEpoch) return;
      applyEnvelope(env, { restoreSaved: true });
      showToast(`Сохранённая ведомость восстановлена: «${file.name}»`);
    } catch (err) {
      if (err?.name === 'AbortError' || reqEpoch !== state.clientEpoch) return;
      showToast(err.message);
    } finally {
      activeControllers.delete(ctrl);
    }
  }

  function openCloseConfirmModal() {
    const modal = el('closeConfirmModal');
    const sub = el('closeConfirmSub');
    if (!modal) return;
    if (sub) {
      if (state.report) {
        const wh = [...state.msFilters.warehouse].join(' + ') || state.report.warehouses?.map((w) => w.warehouse).join(' + ') || 'Все склады';
        sub.textContent = `Активная ведомость: ${wh} (${state.report.fileName}). Сохранить эталон по текущим данным? Текущая ведомость также будет сохранена. Эталон сохраняется только вручную — автоматически он не записывается.`;
      } else {
        sub.textContent = 'Свойства номенклатуры будут сохранены при выходе. Закрыть программу?';
      }
    }
    el('closeConfirmTitle').textContent = state.report ? 'Сохранить эталон?' : 'Закрыть программу?';
    modal.classList.remove('hidden');
  }

  function closeCloseConfirmModal() {
    el('closeConfirmModal')?.classList.add('hidden');
  }

  async function performFinalAppClose() {
    isClosingConfirmed = true;
    closeCloseConfirmModal();
    await fetch('api/shutdown', { method: 'POST', keepalive: true }).catch(() => {});
    try {
      window.close();
    } catch (_) {}
    setTimeout(() => {
      document.body.innerHTML = `
        <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--text);font-family:inherit;padding:24px;text-align:center">
          <div style="background:var(--surface);border:1px solid var(--border-strong);border-radius:12px;padding:28px 36px;max-width:440px;box-shadow:var(--shadow)">
            <h2 style="margin:0 0 8px;font-size:18px">Программа закрыта</h2>
            <p style="margin:0 0 18px;color:var(--text-muted);font-size:13px">Сеанс работы завершён. Вы можете закрыть вкладку или запустить программу снова.</p>
            <button type="button" class="btn btn-beige" onclick="window.location.reload()">Открыть программу снова</button>
          </div>
        </div>
      `;
    }, 180);
  }

  async function uploadExcelFile(file) {
    if (!file) return;
    try {if(!await inspectWorkbook(file))return;}catch(err){showToast(err.message);return;}
    const reqEpoch = ++state.clientEpoch;
    abortActiveRequests();
    const ctrl = new AbortController();
    activeControllers.add(ctrl);
    const fd = new FormData();
    fd.append('file', file);
    showToast(`Загрузка новой ведомости «${file.name}»…`);
    try {
      const res = await fetch('api/upload', {
        method: 'POST',
        cache: 'no-store',
        body: fd,
        signal: ctrl.signal,
      });
      const env = await res.json();
      if (!res.ok) throw new Error(env.error || 'Ошибка загрузки файла');
      if (reqEpoch !== state.clientEpoch) return;
      state.selectedExcelRow = null;
      state.page = 1;
      applyEnvelope(env, { freshNewDb: true });
      showToast(`Готово! Новая ведомость загружена (${fmtInt(env.report.totalItems)} позиций)`);
    } catch (err) {
      if (err?.name === 'AbortError' || reqEpoch !== state.clientEpoch) return;
      showToast(err.message);
    } finally {
      activeControllers.delete(ctrl);
    }
  }

  function syncPropertyFilters() {
    state.staryoMode = !state.unmarkedOnly;
    ensureItemsColgroup(el('itemsTable'));
    for (const [id, active] of [['btnSales12', state.sales12Only], ['btnRelevant', state.unmarkedOnly]]) {
      el(id)?.classList.toggle('property-filter-active', active);
      el(id)?.setAttribute('aria-pressed', String(active));
    }
  }

  function bindEvents() {
    initTableOrderScrollbar();
    // Б80: клик по артикулу или штрихкоду копирует значение в буфер обмена.
    async function copyTextToClipboard(text, toastText) {
      let ok = true;
      try { await navigator.clipboard.writeText(text); } catch (_) {
        try {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          ok = document.execCommand('copy');
          ta.remove();
        } catch (__) { ok = false; }
      }
      showToast(ok ? `${toastText}: ${text}` : `Не удалось скопировать: ${text}`);
    }
    el('tableBody').addEventListener('click', (e) => {
      const span = e.target.closest('[data-copy-sku],[data-copy-barcode]');
      if (!span) return;
      e.preventDefault();
      e.stopPropagation();
      const isSku = span.hasAttribute('data-copy-sku');
      const value = (span.dataset[isSku ? 'copySku' : 'copyBarcode'] || '').trim();
      if (!value) return;
      copyTextToClipboard(value, isSku ? 'Артикул скопирован' : 'Штрихкод скопирован');
    }, true);

    // Клик по кружочку журнала заявок — переключить статус прихода/ожидания
    el('tableBody').addEventListener('click', (e) => {
      const ind = e.target.closest('.journal-indicator');
      if (!ind) return;
      e.preventDefault();
      e.stopPropagation();
      const cell = ind.closest('td.journal-cell');
      if (!cell) return;
      const row = Number(cell.dataset.journalRow);
      const it = state.rowMap.get(row) || (state.report?.items?.find((x) => x.excelRow === row));
      if (!it) return;
      const key = it.sku + '|' + (it.warehouse || '');
      let je = state.orderJournal?.get(row);
      if (!je && state.orderJournalByKey) je = state.orderJournalByKey.get(key);
      if (!je) {
        je = { sku: it.sku, name: it.name, warehouse: it.warehouse || '', orderCount: 0, arrivedCount: 0, status: 'pending' };
      }
      if (je.status === 'arrived') {
        // Было пришло — теперь отмечаем как заказано но не пришло
        je.status = 'pending';
        je.orderCount = (je.orderCount || 0) + 1;
        je.arrivedCount = Math.max(0, (je.arrivedCount || 0) - 1);
      } else {
        // Было ожидание/ничего — отмечаем как пришло
        je.status = 'arrived';
        je.arrivedCount = (je.arrivedCount || 0) + 1;
        je.orderCount = Math.max(0, (je.orderCount || 0) - 1);
      }
      je.lastOrderDate = new Date().toISOString().slice(0, 10);
      if (!state.orderJournal) state.orderJournal = new Map();
      state.orderJournal.set(row, je);
      if (state.orderJournalByKey) state.orderJournalByKey.set(key, je);
      // Перерисовать только эту ячейку
      cell.innerHTML = renderJournalCell(it);
      state.hasUnsavedChanges = true;
    }, true);
    let nameEditQueue = Promise.resolve();
    function applyNameEditResult(env, row, value, input) {
      const returnedItem = env?.report?.items?.find(item => Number(item.excelRow) === row);
      if (!returnedItem || returnedItem.name !== value) throw new Error(`Сервер не подтвердил изменение строки ${row}`);
      state.nameOverrides = env.nameOverrides || state.nameOverrides || {};
      // Не применять весь state envelope: это перестраивает таблицу и может
      // поменять визуальный порядок строк во время blur. Синхронизируем только
      // запись с точным ExcelRow, не позицию элемента в отсортированном списке.
      const update = items => {
        for (const item of items || []) if (Number(item.excelRow) === row) item.name = value;
      };
      update(state.report?.items);
      update(state.filteredItems);
      const mapped = state.rowMap.get(row);
      if (mapped) mapped.name = value;
      if (input?.isConnected) {
        input.value = value;
        input.dataset.originalName = value;
        delete input.dataset.pendingName;
      }
      if (state.report) populateFilterDropdowns(state.report);
    }
    const cleanEditedName = value => String(value ?? '')
      .replace(/[\r\n\t]/g, ' ')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim()
      .slice(0, 500);
    el('tableBody').addEventListener('focusin', e => {
      const input = e.target.closest('[data-edit-name]');
      if (!input) return;
      input.dataset.originalName = input.value;
    });
    el('tableBody').addEventListener('keydown', e => {
      const input = e.target.closest('[data-edit-name]');
      if (!input) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        input.value = input.dataset.originalName ?? input.value;
        input.blur();
      }
    });
    el('tableBody').addEventListener('focusout', e => {
      const input = e.target.closest('[data-edit-name]');
      if (!input) return;
      const value = cleanEditedName(input.value);
      const original = input.dataset.originalName ?? '';
      input.value = value;
      if (value === original) return;
      const row = Number(input.dataset.editName), epoch = state.clientEpoch;
      input.dataset.pendingName = value;
      state.hasUnsavedChanges = true;
      nameEditQueue = nameEditQueue.then(async () => {
        if (epoch !== state.clientEpoch) return;
        try {
          const env = await apiPost('api/name-override', {excelRow: row, name: value}, {unabortable: true});
          if (epoch !== state.clientEpoch) return;
          applyNameEditResult(env, row, value, input);
          state.hasUnsavedChanges = true;
        } catch (err) {
          if (input.isConnected && input.dataset.pendingName === value) {
            input.value = original;
            input.dataset.originalName = original;
          }
          showToast(`Не удалось сохранить номенклатуру: ${err.message}`);
        }
      });
    });
    document.addEventListener('click',e=>{if(e.target.closest('[data-edit-name]'))hideWarehouseStock();});
    el('btnSaveFields').addEventListener('click', saveFields);
    // Б83: обновление программы по присланному файлу новой версии.
    el('btnUpdateApp')?.addEventListener('click', async () => {
      const btn = el('btnUpdateApp'); btn.disabled = true;
      try {
        const picked = await apiPost('api/settings/pick-file', {title: 'Выберите файл обновления программы (EXE новой версии)'}, {unabortable:true});
        if (!picked || picked.cancelled || !picked.path) return;
        const fileName = String(picked.path).split(/[\\/]/).pop();
        const ok = await safetyDialog('Обновить программу?', `Файл обновления: ${fileName}\n\nПрограмма сохранит текущую ведомость, закроется, обновится по этому файлу и запустится снова уже новой версией.`);
        if (!ok) return;
        const res = await apiPost('api/update/apply', {path: picked.path}, {unabortable:true});
        // Б86: обновление — штатное закрытие, а не «уход со страницы»:
        // без этого флага браузер показывал лишний системный вопрос
        // «Уйти?» и старое окно не закрывалось, вися мёртвой заглушкой.
        isClosingConfirmed = true;
        showToast(res.mode === 'setup' ? 'Запущен установщик новой версии — программа закрывается' : 'Обновление принято: программа сейчас перезапустится новой версией');
        setTimeout(() => { try { window.close(); } catch (_) {} }, 700);
      } catch (err) { showToast(`Не удалось обновить программу: ${err.message}`); }
      finally { btn.disabled = false; }
    });
    // Б77: окно предпросмотра перекрывает основную кнопку — своя рядом.
    el('btnSaveFieldsPreview')?.addEventListener('click', saveFields);
    function closeAdminNotice() {
      el('adminNoticeModal').classList.add('hidden');
      el('btnToggleAdvanced').focus();
    }
    el('btnAdminNoticeOk').addEventListener('click', closeAdminNotice);
    el('adminNoticeModal').addEventListener('click', e => {
      if (e.target === el('adminNoticeModal')) closeAdminNotice();
    });
    el('adminNoticeModal').addEventListener('keydown', e => {
      if (e.key === 'Tab') { e.preventDefault(); el('btnAdminNoticeOk').focus(); }
    });
    let paramsClicks = 0;
    syncPropertyFilters();
    // Батч-59: «Продажи 12 мес.» и «Актуально» переключаются одним кликом.
    for (const [id, field] of [['btnSales12','sales12Only'], ['btnRelevant','unmarkedOnly']]) {
      el(id).addEventListener('click', () => {
        const anchor=id==='btnRelevant'?captureTableAnchor():null;
        state[field] = !state[field];
        syncPropertyFilters();
        refreshExcelTable(anchor);
        if (state.report) renderOverstockView(state.report);
      });
    }
    el('btnCompareEtalon').addEventListener('click',async()=>{
      const button=el('btnCompareEtalon');button.disabled=true;
      const generation=++comparisonGeneration,epoch=state.clientEpoch;
      try {
        if(!state.report)throw new Error('Сначала загрузите текущую ведомость');
        await syncProperties();
        const data=await apiGet('api/etalon/compare');
        if(generation!==comparisonGeneration || epoch!==state.clientEpoch)return;
        state.comparison=new Map((data.rows||[]).map(row=>[Number(row.excelRow),row]));
        // Б70: уведомление о птичках, снятых автоматически (товар «ожил»
        // или остаток вырос по сравнению с эталоном).
        const unmarked=(data.rows||[]).filter(row=>row.etalonChecked&&row.stockIncreased).length;
        if(unmarked)showToast(`Сняты птички «+» (остаток вырос): ${unmarked} поз.`);
        closeExcelFilter();hideRatingChartPopover();switchTabUI('table');
        button.setAttribute('aria-pressed','true');button.classList.add('property-filter-active');el('comparisonHint').classList.remove('hidden');
        refreshExcelTable();
      } catch(err) {if(generation===comparisonGeneration)showToast(`Ошибка сравнения: ${err.message}`);}
      finally {button.disabled=false;}
    });
    // Б70: эталон сохраняется ТОЛЬКО вручную — этой функцией пользуются
    // кнопка «Сохранить эталон Номенклатуры» и вопрос при выходе.
    async function saveEtalonWithConfirm(epoch) {
      await syncProperties();
      const preview=await apiGet('api/etalon/preview');
      if(!await safetyDialog('Заменить действующий эталон?',`Действующий эталон: ${preview.source||'источник неизвестен'} • ${preview.savedAt||'не сохранён'}\nНовый источник: ${preview.newSource}\nПозиций: ${preview.total}\nИзменится галочек: ${preview.marks}\nОстатков: ${preview.stocks}\nРейтингов: ${preview.ratings}\nДобавится новых строк: ${preview.added}\n\nПредыдущий эталон останется в истории (до 10 версий).`))return false;
      const result=await apiPost('api/etalon/save-confirmed',{token:preview.token}, {unabortable:true});
      if(epoch===state.clientEpoch && result.state) keepPropertyRowsStable(()=>applyEnvelope(result.state));
      updateEtalon(result);
      exitComparison(true);
      showToast(`Эталон сохранён: ${formatStorageStatus(result.fileName,result.savedAt)}`);
      return true;
    }
    el('btnSaveEtalon').addEventListener('click', async () => {
      const epoch=state.clientEpoch;
      const button=el('btnSaveEtalon');button.disabled=true;
      try { await saveEtalonWithConfirm(epoch); }
      catch(err) {showToast(`Ошибка сохранения эталона: ${err.message}`);}
      finally {button.disabled=false;}
    });
    el('btnExportEtalon').addEventListener('click',async()=>{
      const button=el('btnExportEtalon');button.disabled=true;
      try {
        // Export the stored snapshot only; never save/refresh it implicitly.
        const exported=await downloadNomenclature('api/etalon/export');
        showToast(exported?.fileName?`Сохранённый эталон выгружен: Загрузки / Эталон • ${exported.fileName}. Рейтинг и остаток не изменены.`:'Сохранённый эталон выгружен. Рейтинг и остаток не изменены.');
      } catch(err) {showToast(`Ошибка выгрузки эталона: ${err.message}`);}
      finally {button.disabled=false;}
    });
    // Б70: «Указать путь сохранения» — папки эталона, ведомости и журнала заявок.
    el('btnSavePaths').addEventListener('click', async () => {
      el('savePathsModal').classList.remove('hidden');
      try {
        const data = await apiGet('api/settings/paths');
        el('savePathEtalon').value = data.etalonCustom ? data.etalonDir : '';
        el('savePathWorkbook').value = data.workbookCustom ? data.workbookDir : '';
        el('savePathJournal').value = data.journalCustom ? data.journalDir : '';
        el('savePathEtalonHint').textContent = `Сейчас эталон сохраняется: ${data.etalonDir}`;
        el('savePathWorkbookHint').textContent = `Сейчас ведомости сохраняются: ${data.workbookDir}`;
        el('savePathJournalHint').textContent = `Сейчас журнал заявок сохраняется: ${data.journalDir}`;
        // Попробуем загрузить журнал из папки журнала, если там есть файл
        if (data.journalDir) {
          try {
            const jd = await apiGet('api/settings/load-journal');
            if (jd.found && jd.orderJournal) {
              const mj = new Map();
              for (const [row, entry] of Object.entries(jd.orderJournal)) mj.set(Number(row), entry);
              const byKey = new Map();
              for (const [row, entry] of mj) {
                if (entry && entry.sku) {
                  const k = entry.sku + '|' + (entry.warehouse || '');
                  byKey.set(k, entry);
                }
              }
              state.orderJournal = mj;
              state.orderJournalByKey = byKey;
              showToast(`Журнал заявок загружен из папки: ${mj.size} записей`);
            }
          } catch (_) {}
        }
      } catch (err) { showToast(err.message); }
    });
    el('btnSavePathsOk').addEventListener('click', async () => {
      const btn = el('btnSavePathsOk'); btn.disabled = true;
      try {
        await apiPost('api/settings/paths', {
          etalonDir: el('savePathEtalon').value.trim(),
          workbookDir: el('savePathWorkbook').value.trim(),
          journalDir: el('savePathJournal').value.trim(),
        }, {unabortable:true});
        el('savePathsModal').classList.add('hidden');
        showToast('Пути сохранения обновлены');
      } catch (err) { showToast(`Не удалось сохранить пути: ${err.message}`); }
      finally { btn.disabled = false; }
    });
    // Б71: папка выбирается настоящим окном на компьютере, а не вводом.
    async function pickFolderInto(inputId, title) {
      try {
        const res = await apiPost('api/settings/pick-folder', {title}, {unabortable:true});
        if (res.path) el(inputId).value = res.path;
      } catch (err) { showToast(`Не удалось выбрать папку: ${err.message}`); }
    }
    el('btnPickEtalonDir').addEventListener('click', () => pickFolderInto('savePathEtalon', 'Папка сохранения эталона'));
    el('btnPickWorkbookDir').addEventListener('click', () => pickFolderInto('savePathWorkbook', 'Папка сохранения текущей ведомости'));
    el('btnPickJournalDir').addEventListener('click', () => pickFolderInto('savePathJournal', 'Папка сохранения журнала заявок'));
    el('btnCloseSavePaths').addEventListener('click', () => el('savePathsModal').classList.add('hidden'));
    el('btnSavePathsCancel').addEventListener('click', () => el('savePathsModal').classList.add('hidden'));

    // Б70: «Настройка почты» — параметры SMTP своей почты.
    el('btnMailSettings').addEventListener('click', async () => {
      el('mailSettingsModal').classList.remove('hidden');
      try {
        const data = await apiGet('api/settings/mail');
        el('mailHost').value = data.host || '';
        el('mailPort').value = data.port || '';
        el('mailUsername').value = data.username || '';
        el('mailFrom').value = data.from || '';
        el('mailCopy1').value = data.copy1 || '';
        el('mailCopy2').value = data.copy2 || '';
        el('mailUseTLS').checked = Boolean(data.useTLS);
        el('mailPassword').value = '';
        el('mailPassword').placeholder = data.hasPassword ? 'Пароль сохранён — оставьте пустым, чтобы не менять' : 'Пароль почты или пароль приложения';
      } catch (err) { showToast(err.message); }
    });
    // Б71: голый домен («mail.ru») — не сервер; подставляем настоящий SMTP.
    const SMTP_KNOWN_HOSTS = {'mail.ru':'smtp.mail.ru','bk.ru':'smtp.mail.ru','inbox.ru':'smtp.mail.ru','list.ru':'smtp.mail.ru','yandex.ru':'smtp.yandex.ru','ya.ru':'smtp.yandex.ru','gmail.com':'smtp.gmail.com','outlook.com':'smtp.office365.com','hotmail.com':'smtp.office365.com','rambler.ru':'smtp.rambler.ru'};
    function normalizeMailHostField() {
      const input = el('mailHost');
      const h = input.value.trim().toLowerCase();
      if (SMTP_KNOWN_HOSTS[h]) { input.value = SMTP_KNOWN_HOSTS[h]; showToast(`Почтовый сервер исправлен: ${SMTP_KNOWN_HOSTS[h]}`); return; }
      if (!h && el('mailUsername').value.includes('@')) {
        const dom = el('mailUsername').value.split('@').pop().trim().toLowerCase();
        if (SMTP_KNOWN_HOSTS[dom]) input.value = SMTP_KNOWN_HOSTS[dom];
      }
    }
    function syncMailTlsByPort() {
      const p = Number(el('mailPort').value);
      if (p === 465) el('mailUseTLS').checked = true;
      else if (p === 587) el('mailUseTLS').checked = false;
    }
    el('mailHost').addEventListener('change', normalizeMailHostField);
    el('mailUsername').addEventListener('change', normalizeMailHostField);
    el('mailPort').addEventListener('change', syncMailTlsByPort);
    const mailSettingsPayload = () => ({host: el('mailHost').value.trim(), port: Number(el('mailPort').value) || 0, username: el('mailUsername').value.trim(), password: el('mailPassword').value, from: el('mailFrom').value.trim(), useTLS: el('mailUseTLS').checked, copy1: el('mailCopy1').value.trim(), copy2: el('mailCopy2').value.trim()});
    el('btnMailSettingsOk').addEventListener('click', async () => {
      const btn = el('btnMailSettingsOk'); btn.disabled = true;
      try {
        normalizeMailHostField(); syncMailTlsByPort();
        await apiPost('api/settings/mail', mailSettingsPayload(), {unabortable:true});
        el('mailSettingsModal').classList.add('hidden');
        showToast('Настройки почты сохранены');
      } catch (err) { showToast(`Не удалось сохранить настройки почты: ${err.message}`); }
      finally { btn.disabled = false; }
    });
    // Б71: проверка — тестовое письмо самому себе, ошибка видна сразу.
    el('btnMailTest').addEventListener('click', async () => {
      const btn = el('btnMailTest'); btn.disabled = true;
      el('mailTestResult').textContent = 'Отправляю тестовое письмо…';
      try {
        normalizeMailHostField(); syncMailTlsByPort();
        await apiPost('api/settings/mail', mailSettingsPayload(), {unabortable:true});
        const res = await apiPost('api/settings/mail-test', {}, {unabortable:true});
        el('mailTestResult').textContent = `Тестовое письмо отправлено на ${res.to}. Проверьте «Входящие» (и папку «Спам»).`;
        showToast('Почта работает: тестовое письмо отправлено');
      } catch (err) {
        el('mailTestResult').textContent = `Не отправлено: ${err.message}`;
        showToast(`Почта не отправлена: ${err.message}`);
      }
      finally { btn.disabled = false; }
    });
    el('btnCloseMailSettings').addEventListener('click', () => el('mailSettingsModal').classList.add('hidden'));
    el('btnMailSettingsCancel').addEventListener('click', () => el('mailSettingsModal').classList.add('hidden'));

    // Б70: отправка заказа по почте из вкладки «Заказ» (столбец «Почта»).
    let mailCtx = null;
    function fillMailAddresses(data) {
      const emails = data.emails || [];
      el('mailToSelect').innerHTML = emails.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
      el('mailToSelectWrap').classList.toggle('hidden', !emails.length);
      const preset = data.last || emails[0] || '';
      el('mailToInput').value = preset;
      if (preset && emails.includes(preset)) el('mailToSelect').value = preset;
    }
    async function openMailSend(supplier, warehouse, extended) {
      mailCtx = { supplier, warehouse, extended };
      el('mailSendSub').textContent = `Заказ: ${supplier} • ${warehouse || 'Склад не указан'} — тот же файл, что по кнопке «Заказ», уйдёт вложением в письмо.`;
      el('mailToInput').value = '';
      el('mailComment').value = '';
      el('mailToSelect').innerHTML = '';
      el('mailToSelectWrap').classList.add('hidden');
      el('mailSendModal').classList.remove('hidden');
      try {
        fillMailAddresses(await apiGet(`api/supplier-emails?supplier=${encodeURIComponent(supplier)}&warehouse=${encodeURIComponent(warehouse)}`));
      } catch (_) {}
      el('mailToInput').focus();
    }
    // Б73: ненужный адрес убирается из списка поставщика.
    el('btnMailAddrDelete').addEventListener('click', async () => {
      const email = el('mailToSelect').value;
      if (!email || !mailCtx) return;
      try {
        const data = await apiPost('api/supplier-emails/remove', {supplier: mailCtx.supplier, warehouse: mailCtx.warehouse, email}, {unabortable:true});
        fillMailAddresses(data);
        showToast(`Адрес удалён из списка: ${email}`);
      } catch (err) { showToast(`Не удалось удалить адрес: ${err.message}`); }
    });
    el('mailToSelect').addEventListener('change', () => { el('mailToInput').value = el('mailToSelect').value; });
    el('btnMailSendOk').addEventListener('click', async () => {
      if (!mailCtx) return;
      const btn = el('btnMailSendOk'); btn.disabled = true;
      try {
        const res = await apiPost('api/orders/send-mail', {supplier: mailCtx.supplier, warehouse: mailCtx.warehouse, extended: mailCtx.extended, to: el('mailToInput').value.trim(), comment: el('mailComment').value.trim()}, {unabortable:true});
        el('mailSendModal').classList.add('hidden');
        let copiesNote = '';
        if (Array.isArray(res.copiesSent) && res.copiesSent.length) copiesNote = `; копии: ${res.copiesSent.join(', ')}`;
        if (Array.isArray(res.copiesFailed) && res.copiesFailed.length) copiesNote += `; НЕ ушли копии: ${res.copiesFailed.join(', ')}`;
        showToast(`Заказ отправлен по почте: ${res.to} (${res.fileName})${copiesNote}`);
        refreshMailSentMarks();
      } catch (err) { showToast(`Не удалось отправить заказ: ${err.message}`); }
      finally { btn.disabled = false; }
    });
    el('btnCloseMailSend').addEventListener('click', () => el('mailSendModal').classList.add('hidden'));
    el('btnMailSendCancel').addEventListener('click', () => el('mailSendModal').classList.add('hidden'));

    // Б90: «Задвоенный товар» и «Неактуальный товар» — анализ текущей ведомости.
    const scanStore = {
      get(key, def) { try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : def; } catch (_) { return def; } },
      set(key, val) { try { localStorage.setItem(key, String(val)); } catch (_) {} },
    };
    let dupThreshold = Math.min(100, Math.max(0, scanStore.get('ostatki.dupThreshold.v2', 100)));
    // Б93: процент противоречия: ключ совпал, но названия похожи меньше —
    // вместо «ОК» пара помечается «Противоречие». Выставляется в окне.
    let dupContraPct = Math.min(100, Math.max(0, scanStore.get('ostatki.dupContraPct.v1', 70)));
    const dupTableFilters = Object.create(null);
    const staleTableFilters = Object.create(null);
    const dupTableSort = {key:'',dir:'asc'};
    const staleTableSort = {key:'',dir:'asc'};
    let scanExcelMenu = null;
    let staleMonthsSetting = Math.min(36, Math.max(1, scanStore.get('ostatki.staleMonths.v1', 6)));
    let staleCmpMap = null;
    let lastDupShown = [];
    let lastStaleShown = [];
    let dupRenderedPairs = [];
    let staleRenderedRows = [];
    let dupRenderEpoch = 0;

    // Б91: галочка «неактуальный» в этих таблицах — та же отметка «+», что в
    // главной таблице (птичка в столбце «+»): подсказка по товару становится
    // 0, включённая кнопка «Актуально» товар скрывает, отметка сохраняется.
    function scanMarkCell(it) {
      const checked = state.staryoRows.has(it.excelRow) ? ' checked' : '';
      return `<td class="scan-mark"><input type="checkbox" data-scan-mark="${it.excelRow}"${checked} title="Отметить товар неактуальным (отметка «+», как в главной таблице)" /></td>`;
    }
    function setScanProductMarked(item, checked) {
      const key = propertyKey(item);
      if (checked) { markStocks[key] = Number(item.closingStock) || 0; state.staryoRows.add(item.excelRow); }
      else { delete markStocks[key]; state.staryoRows.delete(item.excelRow); }
      rememberNomenclatureProperties([item]);
      recomputeReportSummaries(state.report);
      renderKPIs(state.report);
      syncProperties().catch(err => showToast(err.message));
      renderTable();
      showToast(checked ? 'Товар отмечен неактуальным (отметка «+»)' : 'Отметка «неактуальный» снята');
    }
    function bindScanMarks(box) {
      box.addEventListener('change', (e) => {
        const chk = e.target.closest('input[data-scan-mark]');
        if (!chk) return;
        const item = state.rowMap.get(Number(chk.dataset.scanMark));
        if (item) setScanProductMarked(item, chk.checked);
      });
    }


    // Б93: артикул/штрихкод «0» (одни нули) — это отсутствие данных, не ключ.
    const zeroKey = s => /^0+$/.test(s) ? '' : s;
    const normSkuKey = v => zeroKey(String(v || '').trim().toLowerCase());
    const normBarcodeKey = v => zeroKey(String(v || '').replace(/\s+/g, '').toLowerCase());
    const normNameStrict = v => String(v || '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

    // Б92/Б93: жёсткий порядок сравнения пары: 1) штрихкод, 2) артикул,
    // 3) наименование. Итоги:
    //  'exact' («ОК») — ключ совпал и сходство названий не ниже процента
    //    противоречия (dupContraPct);
    //  'contradiction' («Противоречие») — один ключ совпал, а второй разный,
    //    либо ключ совпал, но названия похожи меньше процента противоречия;
    //  'veto' — совпадение 0, пары в таблице нет: ни один ключ не совпал;
    //  'percent' — процент сходства названий: только когда по штрихкоду и
    //    артикулу сравнивать нечего. Если хоть у одного товара штрихкод или
    //    артикул не ноль — к наименованию не переходим (вето).
    function classifyPair(a, b) {
      const bcA = normBarcodeKey(a.barcode), bcB = normBarcodeKey(b.barcode);
      const skA = normSkuKey(a.sku), skB = normSkuKey(b.sku);
      const bothBc = Boolean(bcA && bcB), bothSku = Boolean(skA && skB);
      if (bothBc && bcA === bcB) {
        if (bothSku && skA !== skB) return { type: 'contradiction', kind: 'штрихкод', reason: 'штрихкод совпал, артикул разный' };
        const ns = nameSimilarityPercent(a.name, b.name);
        if (ns < dupContraPct) return { type: 'contradiction', kind: 'штрихкод', reason: `сходство названий: ${ns}%`, nameSim: ns };
        return { type: 'exact', kind: 'штрихкод', nameSim: ns };
      }
      if (bothBc && bcA !== bcB) {
        if (bothSku && skA === skB) return { type: 'contradiction', kind: 'артикул', reason: 'артикул совпал, штрихкод разный' };
        return { type: 'veto' };
      }
      if (bothSku) {
        if (skA !== skB) return { type: 'veto' };
        const ns = nameSimilarityPercent(a.name, b.name);
        if (ns < dupContraPct) return { type: 'contradiction', kind: 'артикул', reason: `сходство названий: ${ns}%`, nameSim: ns };
        return { type: 'exact', kind: 'артикул', nameSim: ns };
      }
      if (bcA || bcB || skA || skB) return { type: 'veto' };
      const nmA = normNameStrict(a.name), nmB = normNameStrict(b.name);
      if (nmA && nmA === nmB) return { type: 'exact', kind: 'наименование', nameSim: 100 };
      return { type: 'percent', kind: 'название', nameSim: nameSimilarityPercent(a.name, b.name) };
    }

    // Б93: анализ дублей — продажи за последние 36 месяцев.
    function salesLast36(it) {
      const sales = it.monthlySales || [];
      if (!sales.length) return Number(it.sumSalesLast12M) || 0;
      let sum = 0;
      for (let i = Math.max(0, sales.length - 36); i < sales.length; i++) sum += Number(sales[i]) || 0;
      return sum;
    }

    // Б92: процент совпадения названий — посимвольное сходство (Левенштейн)
    // по строгой нормализации: отличие в одном слове даёт честные 85–95%,
    // а не 99% за «подпись» и не 67–80% за набор слов.
    const nameSimCache = new Map();
    function nameSimilarityPercent(nameA, nameB) {
      const a = normNameStrict(nameA), b = normNameStrict(nameB);
      if (!a || !b) return 0;
      if (a === b) return 100;
      const cacheKey = a < b ? a + '\n' + b : b + '\n' + a;
      const cached = nameSimCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const m = a.length, n = b.length;
      let prev = new Array(n + 1);
      for (let j = 0; j <= n; j++) prev[j] = j;
      for (let i = 1; i <= m; i++) {
        const cur = new Array(n + 1);
        cur[0] = i;
        for (let j = 1; j <= n; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        }
        prev = cur;
      }
      const pct = Math.max(0, Math.round(100 * (1 - prev[n] / Math.max(m, n))));
      if (nameSimCache.size > 20000) nameSimCache.clear();
      nameSimCache.set(cacheKey, pct);
      return pct;
    }

    const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));
    function duplicatePairLabel(pr) { return pr.type === 'exact' ? 'ОК' : pr.type === 'contradiction' ? 'Противоречие' : `${pr.nameSim}%`; }
    function duplicatePairNote(pr) { return pr.type === 'exact' ? pr.kind : pr.type === 'contradiction' ? (pr.reason || pr.kind) : 'название'; }

    async function findDuplicatePairs(threshold, onProgress = () => {}, isCurrent = () => true) {
      const items = (state.report?.items || []).filter(it => salesLast36(it) > 0);
      const byWh = new Map();
      for (const it of items) {
        const wh = it.warehouse || '';
        if (!byWh.has(wh)) byWh.set(wh, []);
        byWh.get(wh).push(it);
      }
      const candidateGroups = [];
      let preparationCount = 0;
      for (const list of byWh.values()) {
        const addGroups = keyFn => {
          const map = new Map();
          for (const it of list) {
            const key = keyFn(it);
            if (!key) continue;
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(it);
          }
          for (const group of map.values()) if (group.length > 1) candidateGroups.push(group);
        };
        // Ключевые и полные совпадения названия: нужны также при пороге 100%.
        addGroups(it => normBarcodeKey(it.barcode));
        addGroups(it => normSkuKey(it.sku));
        addGroups(it => normNameStrict(it.name));
        // Для порога 100% процентные (неполные) совпадения заведомо не выводятся,
        // поэтому дорогое сравнение по общим фрагментам названий не требуется.
        if (threshold < 100) {
          const tokenBuckets = new Map();
          for (const it of list) {
            const sig = stockNameSignature(it.name);
            const keys = new Set();
            for (const token of sig.tokens) {
              keys.add(token);
              if (token.length >= 4) keys.add('~' + token.slice(0, 4));
            }
            for (const key of keys) {
              if (!tokenBuckets.has(key)) tokenBuckets.set(key, []);
              tokenBuckets.get(key).push(it);
            }
            if (++preparationCount % 1500 === 0) {
              onProgress('Подготовка индексов названий', preparationCount);
              await yieldToUI();
              if (!isCurrent()) return null;
            }
          }
          for (const group of tokenBuckets.values()) if (group.length > 1) candidateGroups.push(group);
        }
        await yieldToUI();
        if (!isCurrent()) return null;
      }
      const estimated = candidateGroups.reduce((sum, group) => sum + group.length * (group.length - 1) / 2, 0);
      let tested = 0;
      const pairs = [];
      const seen = new Set();
      for (const group of candidateGroups) {
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            const a = group[i], b = group[j];
            const key = a.excelRow < b.excelRow ? a.excelRow + '|' + b.excelRow : b.excelRow + '|' + a.excelRow;
            if (!seen.has(key)) {
              seen.add(key);
              const cls = classifyPair(a, b);
              if (cls.type === 'exact' || cls.type === 'contradiction') {
                pairs.push({ a, b, type: cls.type, kind: cls.kind, reason: cls.reason || '', nameSim: cls.nameSim ?? nameSimilarityPercent(a.name, b.name) });
              } else if (cls.type === 'percent' && cls.nameSim >= threshold && cls.nameSim < 100) {
                pairs.push({ a, b, type: 'percent', kind: 'название', nameSim: cls.nameSim });
              }
            }
            tested++;
            if (tested % 1200 === 0) {
              onProgress('Сравнение кандидатов', tested, estimated);
              await yieldToUI();
              if (!isCurrent()) return null;
            }
          }
        }
      }
      const typeRank = type => type === 'exact' ? 0 : type === 'contradiction' ? 1 : 2;
      const compare = (a,b) => (typeRank(a.type)-typeRank(b.type)) || ((b.nameSim||0)-(a.nameSim||0)) || String(a.a.warehouse).localeCompare(String(b.a.warehouse),'ru') || String(a.a.name).localeCompare(String(b.a.name),'ru');
      return await cooperativeScanSort(pairs,compare,isCurrent,(done,total)=>onProgress('Сортировка найденных пар',done,total));
    }

    async function cooperativeScanSort(items, compare, isCurrent = () => true, onProgress = () => {}) {
      let src=items, dst=new Array(items.length), compared=0;
      for(let width=1;width<items.length;width*=2){
        for(let left=0;left<items.length;left+=width*2){
          const mid=Math.min(left+width,items.length),right=Math.min(left+width*2,items.length);
          let i=left,j=mid,k=left;
          while(i<mid&&j<right){dst[k++]=compare(src[i],src[j])<=0?src[i++]:src[j++];if(++compared%12000===0){onProgress(compared,items.length);await yieldToUI();if(!isCurrent())return null;}}
          while(i<mid)dst[k++]=src[i++];while(j<right)dst[k++]=src[j++];
        }
        [src,dst]=[dst,src];onProgress(Math.min(width*2,items.length),items.length);await yieldToUI();if(!isCurrent())return null;
      }
      return src;
    }
    function scanHeader(type,key,label,cls='') {
      return `<th class="${cls}" data-scan-sort="${key}" data-scan-table="${type}"><div class="th-excel-wrap"><span class="th-excel-title">${label}</span><button type="button" class="th-filter-btn" data-scan-filter-col="${type}:${key}" aria-label="Фильтр: ${label}"></button></div></th>`;
    }
    function scanRowValues(type,key,it,pair,index) {
      if(type==='dup') return {
        mark:state.staryoRows.has(it.excelRow)?'+':'',pair:index+1,warehouse:it.warehouse||'',sku:it.sku||'',barcode:it.barcode||'',name:it.name||'',rating:Math.min(5,Math.max(0,Number(it.salesSegment)||0)),sales:fmtInt(it.sumSalesLast12M),stock:fmtStock(it.closingStock),price:fmtMoney(it.purchasePrice),retail:fmtRetail(it),match:duplicatePairLabel(pair),note:duplicatePairNote(pair)
      }[key] ?? '';
      const periods=state.report?.periods||[];
      const lastSale=periods[pair.lastSaleIdx]?.label||'';
      return {mark:state.staryoRows.has(it.excelRow)?'+':'',warehouse:it.warehouse||'',sku:it.sku||'',name:it.name||'',rating:Math.min(5,Math.max(0,Number(it.salesSegment)||0)),stock:fmtStock(it.closingStock),price:fmtMoney(it.purchasePrice),retail:fmtRetail(it),lastSale,silent:pair.silent}[key] ?? '';
    }
    function scanFilterOptions(type,key) {
      const box=el(type==='dup'?'dupResults':'staleResults'), counts=new Map();
      for(const row of box.querySelectorAll('tbody tr')){
        const value=row.getAttribute(`data-f-${key}`)??'';
        counts.set(value,(counts.get(value)||0)+1);
      }
      return [...counts].map(([value,count])=>({value,count,label:value||'(Пустые)'})).sort((a,b)=>ruCollator.compare(a.label,b.label,{numeric:true}));
    }
    function renderScanExcelOptions() {
      if(!scanExcelMenu)return;
      const q=el('scanEfSearch').value.trim().toLocaleLowerCase('ru');
      const visible=scanExcelMenu.options.filter(o=>o.label.toLocaleLowerCase('ru').includes(q));
      const selected=visible.filter(o=>scanExcelMenu.draft.has(o.value)).length;
      const all=visible.length>0&&selected===visible.length;
      const shown=visible.slice(0,scanExcelMenu.limit);
      el('scanEfSelectAll').checked=all;
      el('scanEfSelectAll').indeterminate=selected>0&&!all;
      el('scanEfSelectAllLabel').textContent=q?'(Выделить найденные)':'(Выделить все)';
      el('scanEfOptions').innerHTML=shown.map(o=>`<div class="ef-opt-row"><label class="ms-dd-option-label" title="${esc(o.label)}"><input class="supplier-dd-check" type="checkbox" data-scan-value="${esc(o.value)}" ${scanExcelMenu.draft.has(o.value)?'checked':''}><span class="ms-dd-option-text">${esc(o.label)}</span></label><span class="ef-opt-count">${fmtInt(o.count)}</span></div>`).join('')||'<p class="muted" style="padding:12px">Ничего не найдено</p>';
      if(visible.length>shown.length)el('scanEfOptions').insertAdjacentHTML('beforeend','<button type="button" class="btn btn-secondary btn-sm" id="scanEfMore">Показать ещё</button>');
      el('scanEfCountInfo').textContent=`Выбрано: ${scanExcelMenu.draft.size} из ${scanExcelMenu.options.length}`;
    }
    function syncScanFilterHeaders() {
      document.querySelectorAll('[data-scan-filter-col]').forEach(btn=>{
        const [type,key]=btn.dataset.scanFilterCol.split(':');
        const filters=type==='dup'?dupTableFilters:staleTableFilters;
        const active=Boolean(filters[key]);
        btn.innerHTML=active?filterIcon:caretIcon;
        const th=btn.closest('th');th.classList.toggle('is-col-filtered',active);th.classList.toggle('is-col-open',scanExcelMenu?.anchor===btn);
      });
    }
    function closeScanExcelFilter() {
      const anchor=scanExcelMenu?.anchor;scanExcelMenu=null;
      el('scanExcelFilterPopover').classList.add('hidden');syncScanFilterHeaders();anchor?.focus({preventScroll:true});
    }
    function applyScanFilterSelection(type,key,draft,options) {
      const filters=type==='dup'?dupTableFilters:staleTableFilters;
      if(draft.size===options.length&&options.every(o=>draft.has(o.value)))delete filters[key];
      else filters[key]=new Set(draft);
      const box=el(type==='dup'?'dupResults':'staleResults');
      applyScanTableFilters(box,filters,type==='dup');syncScanFilterHeaders();
      if(type==='dup'){
        lastDupShown=getFilteredDuplicatePairs(dupRenderedPairs);
        el('dupCount').textContent=`Найдено пар: ${lastDupShown.length}${lastDupShown.length<dupRenderedPairs.length?` из ${dupRenderedPairs.length}`:''}`;
      }else{
        lastStaleShown=staleRenderedRows.filter((r,i)=>{const row=box.querySelectorAll('tbody tr')[i];return row&&row.style.display!=='none';});
        el('staleCount').textContent=`Найдено: ${lastStaleShown.length}`;
      }
    }
    function openScanExcelFilter(anchor) {
      const [type,key]=anchor.dataset.scanFilterCol.split(':');
      if(scanExcelMenu?.anchor===anchor){closeScanExcelFilter();return;}
      if(excelMenu)closeExcelFilter();
      const options=scanFilterOptions(type,key),filters=type==='dup'?dupTableFilters:staleTableFilters;
      scanExcelMenu={type,key,anchor,options,limit:500,draft:new Set(filters[key]||options.map(o=>o.value))};
      el('scanEfTitleText').textContent=anchor.closest('th').querySelector('.th-excel-title').textContent;
      el('scanEfClearLabel').textContent=`Удалить фильтр с «${el('scanEfTitleText').textContent}»`;
      el('scanEfClear').disabled=!filters[key];
      el('scanEfSearch').value='';
      const pop=el('scanExcelFilterPopover');pop.classList.toggle('ef-wide',key==='name'||key==='note');pop.classList.remove('hidden');
      renderScanExcelOptions();fitFloatingMenu(pop,anchor);syncScanFilterHeaders();el('scanEfSearch').focus();
    }
    function getFilteredDuplicatePairs(pairs) {
      const active=Object.entries(dupTableFilters).filter(([,set])=>set instanceof Set);
      if(!active.length)return pairs;
      return pairs.filter((pr,index)=>[pr.a,pr.b].some(it=>active.every(([key,values])=>values.has(String(scanRowValues('dup',key,it,pr,index))))));
    }
    async function renderDuplicates(pairsOverride=null) {
      const epoch=++dupRenderEpoch,box=el('dupResults');
      if(!state.report){box.innerHTML='<div class="scan-empty">Сначала загрузите ведомость</div>';el('dupCount').textContent='';return;}
      lastDupShown=[];dupRenderedPairs=[];
      box.innerHTML='<div class="scan-building"><span class="scan-spinner"></span><div><strong>Подготовка поиска дублей…</strong><div class="scan-building-detail">Таблица строится порциями, окно остаётся отзывчивым.</div></div></div>';
      el('dupCount').textContent='Подготовка…';
      let pairs;
      try {
        pairs=pairsOverride?pairsOverride.slice():await findDuplicatePairs(dupThreshold,(phase,done,total)=>{
          if(epoch!==dupRenderEpoch)return;
          el('dupCount').textContent=total?`${phase}: ${fmtInt(done)} из ${fmtInt(total)}`:`${phase}: ${fmtInt(done)}`;
          const detail=box.querySelector('.scan-building-detail');if(detail)detail.textContent=total?`Проверено ${fmtInt(done)} из примерно ${fmtInt(total)}. Идёт построение таблицы.`:`Проверено ${fmtInt(done)}. Идёт построение таблицы.`;
        },()=>epoch===dupRenderEpoch);
      }catch(err){if(epoch===dupRenderEpoch){box.innerHTML=`<div class="scan-empty">Не удалось построить таблицу: ${esc(err.message||err)}</div>`;el('dupCount').textContent='Ошибка поиска';}return;}
      if(epoch!==dupRenderEpoch||pairs===null)return;
      if(dupTableSort.key){
        const sorted=await cooperativeScanSort(pairs,(a,b)=>{
          const av=scanRowValues('dup',dupTableSort.key,a.a,a,0),bv=scanRowValues('dup',dupTableSort.key,b.a,b,0);
          return ruCollator.compare(String(av),String(bv),{numeric:true})*(dupTableSort.dir==='asc'?1:-1);
        },()=>epoch===dupRenderEpoch,(done,total)=>{el('dupCount').textContent=`Сортировка: ${fmtInt(done)} из ${fmtInt(total)}`;});
        if(epoch!==dupRenderEpoch||sorted===null)return;pairs=sorted;
      }
      dupRenderedPairs=pairs;
      if(!pairs.length){box.innerHTML='<div class="scan-empty">Задвоенного товара не найдено. Попробуйте снизить порог совпадения.</div>';el('dupCount').textContent='Пар не найдено';return;}
      const headers=[['mark','Неакт.','scan-mark'],['pair','Пара',''],['warehouse','Склад',''],['sku','Артикул',''],['barcode','Штрихкод',''],['name','Наименование','col-name'],['rating','Рейтинг','seg-col'],['sales','Продажи 12 мес','num'],['stock','Остаток','num'],['price','Цена','num'],['retail','Розничная цена','num'],['match','Совпадение',''],['note','Примечание','']];
      const thead=`<table class="scan-table"><thead><tr>${headers.map(([key,label,cls])=>scanHeader('dup',key,label,cls)).join('')}</tr></thead><tbody></tbody></table><div class="scan-render-progress" role="status">Подготовка строк…</div>`;
      box.innerHTML=thead;syncScanFilterHeaders();const tbody=box.querySelector('tbody'),status=box.querySelector('.scan-render-progress');
      const renderPair=(pr,i)=>{
        const no=i+1,match=duplicatePairLabel(pr),note=duplicatePairNote(pr);
        const rowHtml=(it,first)=>{
          const vals={mark:state.staryoRows.has(it.excelRow)?'+':'',pair:no,warehouse:it.warehouse||'',sku:it.sku||'',barcode:it.barcode||'',name:it.name||'',rating:Math.min(5,Math.max(0,Number(it.salesSegment)||0)),sales:fmtInt(it.sumSalesLast12M),stock:fmtStock(it.closingStock),price:fmtMoney(it.purchasePrice),retail:fmtRetail(it),match,note};
          const attrs=Object.entries(vals).map(([k,v])=>`data-f-${k}="${esc(v)}"`).join(' ');
          const rating=vals.rating;
          return `<tr data-scan-pair="${no}" ${attrs} class="${i%2===1?'scan-pair-alt':''}${first?' scan-pair-first':''}">${scanMarkCell(it)}${first?`<td rowspan="2">${no}</td>`:''}<td>${esc(it.warehouse||'')}</td><td>${esc(it.sku||'')}</td><td>${esc(it.barcode||'')}</td><td>${esc(it.name||'')}</td><td class="num"><span class="seg-pill seg-${rating}">${rating}</span></td><td class="num">${fmtInt(it.sumSalesLast12M)}</td><td class="num">${fmtStock(it.closingStock)}</td><td class="num">${fmtMoney(it.purchasePrice)}</td><td class="num">${fmtRetail(it)}</td>${first?`<td rowspan="2"><span class="${pr.type==='exact'?'match-ok':pr.type==='contradiction'?'match-contra':'match-pct'}">${esc(match)}</span></td><td rowspan="2" class="scan-note">${esc(note)}</td>`:''}</tr>`;
        };return rowHtml(pr.a,true)+rowHtml(pr.b,false);
      };
      for(let start=0;start<pairs.length;start+=40){if(epoch!==dupRenderEpoch)return;const stop=Math.min(pairs.length,start+40),html=[];for(let i=start;i<stop;i++)html.push(renderPair(pairs[i],i));tbody.insertAdjacentHTML('beforeend',html.join(''));if(status)status.textContent=`Создание таблицы: ${fmtInt(stop)} из ${fmtInt(pairs.length)} пар`;if(stop<pairs.length)await yieldToUI();}
      if(epoch!==dupRenderEpoch)return;status?.remove();applyScanTableFilters(box,dupTableFilters,true);syncScanFilterHeaders();
      lastDupShown=getFilteredDuplicatePairs(pairs);el('dupCount').textContent=`Найдено пар: ${lastDupShown.length}${lastDupShown.length<pairs.length?` из ${pairs.length}`:''}`;
    }

    function findStaleProducts(monthsX) {
      const periods = state.report?.periods || [];
      const out = [];
      for (const it of state.report?.items || []) {
        if (!(Number(it.closingStock) > 0)) continue;
        const sales = it.monthlySales || [];
        if (!sales.length) continue;
        let silent = 0;
        for (let i = sales.length - 1; i >= 0; i--) { if (Number(sales[i]) > 0) break; silent++; }
        if (silent < monthsX) continue;
        const lastSaleIdx = sales.length - 1 - silent;
        if (lastSaleIdx < 0) continue; // ещё ни разу не продавался — новый товар
        if (staleCmpMap) {
          const row = staleCmpMap.get(it.excelRow);
          // Б92: по эталону исключаем только выросший остаток. «Новый» — это
          // ни разу не продававшийся (отсечён выше), а не «нет в эталоне»:
          // из-за isNew раньше пропадали товары с 7–20 месяцами молчания.
          if (row && row.stockIncreased) continue;
        }
        out.push({ it, silent, lastSaleIdx });
      }
      out.sort((x, y) => (y.silent - x.silent) || (Number(y.it.closingStock) - Number(x.it.closingStock)));
      return { rows: out, periods };
    }

    function renderStale() {
      const box=el('staleResults');
      if(!state.report){box.innerHTML='<div class="scan-empty">Сначала загрузите ведомость</div>';el('staleCount').textContent='';return;}
      const {rows:allRows,periods}=findStaleProducts(staleMonthsSetting);
      const rows=allRows.slice(0,10000);
      if(staleTableSort.key){
        const key=staleTableSort.key;
        rows.sort((a,b)=>{
          const av=scanRowValues('stale',key,a.it,a,0),bv=scanRowValues('stale',key,b.it,b,0);
          return ruCollator.compare(String(av),String(bv),{numeric:true})*(staleTableSort.dir==='asc'?1:-1);
        });
      }
      staleRenderedRows=rows;
      el('staleSub').textContent=`Товар с остатком, который не продавался указанное число месяцев. Новый товар (ещё ни разу не продавался) не показывается.${staleCmpMap?' По загруженному эталону также исключён товар, чей остаток вырос.':' Загрузите эталон, чтобы также исключать товар с выросшим остатком.'} Галочка слева помечает товар неактуальным (отметка «+», как в главной таблице).`;
      const headers=[['mark','Неакт.','scan-mark'],['warehouse','Склад',''],['sku','Артикул',''],['name','Наименование','col-name'],['rating','Рейтинг','seg-col'],['stock','Остаток','num'],['price','Цена','num'],['retail','Розничная цена','num'],['lastSale','Последняя продажа',''],['silent','Месяцев без продаж','num']];
      const parts=[`<table class="scan-table"><thead><tr>${headers.map(([key,label,cls])=>scanHeader('stale',key,label,cls)).join('')}</tr></thead><tbody>`];
      for(const r of rows){
        const it=r.it,lastSale=periods[r.lastSaleIdx]?.label||'',rating=Math.min(5,Math.max(0,Number(it.salesSegment)||0));
        const vals={mark:state.staryoRows.has(it.excelRow)?'+':'',warehouse:it.warehouse||'',sku:it.sku||'',name:it.name||'',rating,stock:fmtStock(it.closingStock),price:fmtMoney(it.purchasePrice),retail:fmtRetail(it),lastSale,silent:r.silent};
        const attrs=Object.entries(vals).map(([k,v])=>`data-f-${k}="${esc(v)}"`).join(' ');
        parts.push(`<tr ${attrs}>${scanMarkCell(it)}<td>${esc(it.warehouse||'')}</td><td>${esc(it.sku||'')}</td><td>${esc(it.name||'')}</td><td><span class="seg-pill seg-${rating}">${rating}</span></td><td class="num">${fmtStock(it.closingStock)}</td><td class="num">${fmtMoney(it.purchasePrice)}</td><td class="num">${fmtRetail(it)}</td><td>${esc(lastSale)}</td><td class="num">${r.silent}</td></tr>`);
      }
      parts.push('</tbody></table>');box.innerHTML=parts.join('');syncScanFilterHeaders();
      applyScanTableFilters(box,staleTableFilters,false);
      lastStaleShown=rows.filter((r,i)=>box.querySelectorAll('tbody tr')[i]?.style.display!=='none');
      el('staleCount').textContent=allRows.length?`Найдено: ${lastStaleShown.length}${allRows.length>10000?' (показаны первые 10000)':''}`:'Ничего не найдено';
      if(!rows.length)box.innerHTML='<div class="scan-empty">Неактуального товара нет: всё с остатком продавалось в этот срок.</div>';
    }

    function readDupThreshold() {
      const raw = String(el('dupThreshold').value).trim().replace(',', '.');
      const v = raw === '' ? 100 : Math.round(Number(raw));
      dupThreshold = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
      el('dupThreshold').value = String(dupThreshold);
      scanStore.set('ostatki.dupThreshold.v2', dupThreshold);
    }
    function readStaleMonths() {
      const v = Math.round(Number(String(el('staleMonths').value).replace(',', '.')) || 0);
      staleMonthsSetting = Math.min(36, Math.max(1, v || 6));
      el('staleMonths').value = String(staleMonthsSetting);
      scanStore.set('ostatki.staleMonths.v1', staleMonthsSetting);
    }
    function applyScanTableFilters(box,filters,paired) {
      const active=Object.entries(filters).filter(([,set])=>set instanceof Set);
      const rows=[...box.querySelectorAll('tbody tr')];
      const rowMatches=row=>active.every(([key,values])=>values.has(row.getAttribute(`data-f-${key}`)??''));
      if(!paired){for(const row of rows)row.style.display=rowMatches(row)?'':'none';return;}
      const groups=new Map();for(const row of rows){const id=row.dataset.scanPair;if(!groups.has(id))groups.set(id,[]);groups.get(id).push(row);}
      for(const group of groups.values()){const show=!active.length||group.some(row=>rowMatches(row));for(const row of group)row.style.display=show?'':'none';}
    }
    el('dupResults')?.addEventListener('click',e=>{const btn=e.target.closest('[data-scan-filter-col]');if(btn)openScanExcelFilter(btn);});
    el('staleResults')?.addEventListener('click',e=>{const btn=e.target.closest('[data-scan-filter-col]');if(btn)openScanExcelFilter(btn);});
    el('dupResults')?.addEventListener('click',e=>{const th=e.target.closest('th[data-scan-sort]');if(th&&!e.target.closest('[data-scan-filter-col]')){dupTableSort.key=th.dataset.scanSort;dupTableSort.dir=dupTableSort.dir==='asc'?'desc':'asc';renderDuplicates(dupRenderedPairs).catch(err=>showToast(err.message));}});
    el('staleResults')?.addEventListener('click',e=>{const th=e.target.closest('th[data-scan-sort]');if(th&&!e.target.closest('[data-scan-filter-col]')){staleTableSort.key=th.dataset.scanSort;staleTableSort.dir=staleTableSort.dir==='asc'?'desc':'asc';renderStale();}});
    el('scanEfCloseBtn').addEventListener('click',closeScanExcelFilter);
    el('scanEfCancel').addEventListener('click',closeScanExcelFilter);
    el('scanEfSearch').addEventListener('input',renderScanExcelOptions);
    el('scanEfSelectAll').addEventListener('change',e=>{const q=el('scanEfSearch').value.trim().toLocaleLowerCase('ru');for(const o of scanExcelMenu.options.filter(o=>o.label.toLocaleLowerCase('ru').includes(q))){if(e.target.checked)scanExcelMenu.draft.add(o.value);else scanExcelMenu.draft.delete(o.value);}renderScanExcelOptions();});
    el('scanEfOptions').addEventListener('change',e=>{const input=e.target.closest('[data-scan-value]');if(!input)return;if(input.checked)scanExcelMenu.draft.add(input.dataset.scanValue);else scanExcelMenu.draft.delete(input.dataset.scanValue);renderScanExcelOptions();});
    el('scanEfOptions').addEventListener('click',e=>{if(e.target.id==='scanEfMore'){scanExcelMenu.limit+=500;renderScanExcelOptions();}});
    el('scanEfOk').addEventListener('click',()=>{if(!scanExcelMenu)return;const {type,key,draft,options}=scanExcelMenu;applyScanFilterSelection(type,key,draft,options);closeScanExcelFilter();});
    el('scanEfClear').addEventListener('click',()=>{if(!scanExcelMenu)return;const {type,key}=scanExcelMenu;const filters=type==='dup'?dupTableFilters:staleTableFilters;delete filters[key];const box=el(type==='dup'?'dupResults':'staleResults');applyScanTableFilters(box,filters,type==='dup');if(type==='dup'){lastDupShown=getFilteredDuplicatePairs(dupRenderedPairs);el('dupCount').textContent=`Найдено пар: ${lastDupShown.length}`;}else{lastStaleShown=staleRenderedRows.filter((r,i)=>box.querySelectorAll('tbody tr')[i]?.style.display!=='none');el('staleCount').textContent=`Найдено: ${lastStaleShown.length}`;}closeScanExcelFilter();});
    for(const [id,dir] of [['scanEfSortAsc','asc'],['scanEfSortDesc','desc']])el(id).addEventListener('click',()=>{if(!scanExcelMenu)return;const {type,key}=scanExcelMenu;closeScanExcelFilter();if(type==='dup'){dupTableSort.key=key;dupTableSort.dir=dir;renderDuplicates(dupRenderedPairs).catch(err=>showToast(err.message));}else{staleTableSort.key=key;staleTableSort.dir=dir;renderStale();}});
    document.addEventListener('click',e=>{if(scanExcelMenu&&!e.target.closest('#scanExcelFilterPopover,[data-scan-filter-col]'))closeScanExcelFilter();});
    document.addEventListener('keydown',e=>{if(scanExcelMenu&&e.key==='Escape'){e.stopPropagation();closeScanExcelFilter();}if(scanExcelMenu&&e.key==='Enter'&&e.target===el('scanEfSearch'))el('scanEfOk').click();});
    el('btnDuplicates')?.addEventListener('click', () => {
      if (!state.report) { showToast('Сначала загрузите ведомость'); return; }
      el('dupThreshold').value = String(dupThreshold);
      if (el('dupContraPct')) el('dupContraPct').value = String(dupContraPct);
      el('dupModal').classList.remove('hidden');
      renderDuplicates().catch(err => showToast(`Не удалось построить таблицу дублей: ${err.message}`));
    });
    // Б93: процент противоречия выставляется в окне — таблица сразу переписывается.
    el('dupContraPct')?.addEventListener('input', () => {
      const v = Math.round(Number(String(el('dupContraPct').value).replace(',', '.')));
      if (Number.isFinite(v) && v >= 0 && v <= 100) { dupContraPct = v; scanStore.set('ostatki.dupContraPct.v1', v); }
      renderDuplicates().catch(err => showToast(`Не удалось построить таблицу дублей: ${err.message}`));
    });
    el('dupContraPct')?.addEventListener('change', () => {
      const v = Math.round(Number(String(el('dupContraPct').value).replace(',', '.')) || 0);
      dupContraPct = Math.min(100, Math.max(0, Number.isFinite(v) ? v : 70));
      el('dupContraPct').value = String(dupContraPct);
      scanStore.set('ostatki.dupContraPct.v1', dupContraPct);
      renderDuplicates().catch(err => showToast(`Не удалось построить таблицу дублей: ${err.message}`));
    });
    // Б91: кнопки «Найти заново» нет — таблица переписывается сразу при вводе.
    el('dupThreshold')?.addEventListener('input', () => {
      const v = Math.round(Number(String(el('dupThreshold').value).replace(',', '.')));
      if (Number.isFinite(v) && v >= 0 && v <= 100) { dupThreshold = v; scanStore.set('ostatki.dupThreshold.v2', v); }
      renderDuplicates();
    });
    el('dupThreshold')?.addEventListener('change', () => { readDupThreshold(); renderDuplicates().catch(err => showToast(`Не удалось построить таблицу дублей: ${err.message}`)); });
    const closeDuplicateModal = () => { dupRenderEpoch++; el('dupModal').classList.add('hidden'); };
    el('btnCloseDup')?.addEventListener('click', closeDuplicateModal);
    el('btnDupOk')?.addEventListener('click', closeDuplicateModal);
    el('btnStaleProducts')?.addEventListener('click', async () => {
      if (!state.report) { showToast('Сначала загрузите ведомость'); return; }
      el('staleMonths').value = String(staleMonthsSetting);
      el('staleModal').classList.remove('hidden');
      staleCmpMap = null;
      renderStale();
      if (etalonLoaded) {
        try {
          const data = await apiGet('api/etalon/compare');
          staleCmpMap = new Map((data.rows || []).map(r => [Number(r.excelRow), r]));
          renderStale();
        } catch (_) { staleCmpMap = null; }
      }
    });
    // Б91: список переписывается сразу при вводе числа месяцев.
    el('staleMonths')?.addEventListener('input', () => {
      const v = Math.round(Number(String(el('staleMonths').value).replace(',', '.')));
      if (Number.isFinite(v) && v >= 1 && v <= 36) { staleMonthsSetting = v; scanStore.set('ostatki.staleMonths.v1', v); }
      renderStale();
    });
    el('staleMonths')?.addEventListener('change', () => { readStaleMonths(); renderStale(); });
    el('btnCloseStale')?.addEventListener('click', () => el('staleModal').classList.add('hidden'));
    el('btnStaleOk')?.addEventListener('click', () => el('staleModal').classList.add('hidden'));
    bindScanMarks(el('dupResults'));
    bindScanMarks(el('staleResults'));

    // Б91: сохранение таблиц в Excel (файл собирает сервер: api/export/scan-table).
    async function exportScanTable(fileName, sheetName, headers, rows, numericCols) {
      try {
        const res = await fetch('api/export/scan-table', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName, sheetName, headers, rows, numericCols }) });
        if (!res.ok) { let msg = 'Не удалось сохранить в Excel'; try { const d = await res.json(); msg = d.error || msg; } catch (_) {} throw new Error(msg); }
        const url = URL.createObjectURL(await res.blob()), link = document.createElement('a');
        const disposition = res.headers?.get('Content-Disposition') || '';
        const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
        link.href = url; link.download = match ? decodeURIComponent(match[1]) : fileName;
        isDownloadingFile = true; document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => { URL.revokeObjectURL(url); isDownloadingFile = false; }, 1500);
        showToast('Файл Excel сохранён');
      } catch (err) { showToast(`Ошибка сохранения в Excel: ${err.message}`); }
    }
    el('btnDupExport')?.addEventListener('click', () => {
      if (!lastDupShown.length) { showToast('Нет данных для сохранения'); return; }
      const headers = ['Неактуальный', 'Пара', 'Склад', 'Артикул', 'Штрихкод', 'Наименование', 'Рейтинг', 'Продажи 12 мес', 'Остаток', 'Цена', 'Розничная цена', 'Совпадение', 'Примечание'];
      const rows = [];
      lastDupShown.forEach((pr, i) => {
        const match = duplicatePairLabel(pr), note = duplicatePairNote(pr);
        for (const it of [pr.a, pr.b]) rows.push([state.staryoRows.has(it.excelRow) ? '+' : '', String(i + 1), it.warehouse || '', it.sku || '', it.barcode || '', it.name || '', String(Number(it.salesSegment)||0), String(Number(it.sumSalesLast12M)||0), String(Number(it.closingStock) || 0), String(Number(it.purchasePrice)||0), String(Number(it.retailPrice)||0), match, note]);
      });
      exportScanTable(`Задвоенный товар, ${new Date().toLocaleDateString('ru-RU')}.xlsx`, 'Задвоенный товар', headers, rows, [6, 7, 8, 9, 10]);
    });
    el('btnStaleExport')?.addEventListener('click', () => {
      if (!lastStaleShown.length) { showToast('Нет данных для сохранения'); return; }
      const periods = state.report?.periods || [];
      const headers = ['Неактуальный', 'Склад', 'Артикул', 'Наименование', 'Рейтинг', 'Остаток', 'Цена', 'Розничная цена', 'Последняя продажа', 'Месяцев без продаж'];
      const rows = lastStaleShown.map(r => [state.staryoRows.has(r.it.excelRow) ? '+' : '', r.it.warehouse || '', r.it.sku || '', r.it.name || '', String(Number(r.it.salesSegment)||0), String(Number(r.it.closingStock) || 0), String(Number(r.it.purchasePrice)||0), String(Number(r.it.retailPrice)||0), periods[r.lastSaleIdx]?.label || '', String(r.silent)]);
      exportScanTable(`Неактуальный товар, ${new Date().toLocaleDateString('ru-RU')}.xlsx`, 'Неактуальный товар', headers, rows, [5, 6, 7, 9]);
    });

    el('btnLoadJournal').addEventListener('click',()=>el('journalFileInput').click());
    el('etalonFileInput').addEventListener('change',async e=>{
      const file=e.target.files?.[0];if(!file)return;
      const epoch=state.clientEpoch;
      const button=el('btnLoadEtalon');button.disabled=true;
      referenceError='';referenceLoading=true;renderSafetyStatus();
      try {
        await syncProperties();
        if(etalonLoaded && !await safetyDialog('Заменить эталон из файла?',`Текущий эталон: ${referenceName}\nНовый файл: ${file.name}\nРабочие галочки будут применены из загруженного эталона. Предыдущий эталон останется в истории.`))return;
        const form=new FormData();form.append('file',file);
        const res=await fetch('api/etalon/import',{method:'POST',body:form});
        const data=await res.json();if(!res.ok)throw new Error(data.error||'Не удалось загрузить эталон');
        updateEtalon(data);
        if(etalonLoaded)approveReferenceLoad();
        nomenclatureProperties=data.properties||{};
        nomenclatureRecords=data.nomenclature||{};
        acknowledgedProperties={...nomenclatureProperties};propertiesRevision+=1;propertiesDirty=false;
        exitComparison();
        if(epoch===state.clientEpoch && data.state)applyEnvelope(data.state);
        applyNomenclatureProperties();
        if(pendingWorkbookAfterEtalon){pendingWorkbookAfterEtalon=false;el('fileInput').click();return;}
        showToast('Эталон загружен в программу. Рейтинг и остаток эталона сохранены; рабочие остатки 1С не изменены.');
      } catch(err) {
        referenceError = err.message || 'неизвестная ошибка';
        renderSafetyStatus();
        showToast(`Ошибка загрузки эталона: ${referenceError}`);
      }
      finally {referenceLoading=false;renderSafetyStatus();e.target.value='';button.disabled=false;}
    });
    el('journalFileInput').addEventListener('change',async e=>{
      const file=e.target.files?.[0];if(!file)return;
      const button=el('btnLoadJournal');button.disabled=true;
      try {
        const text=await file.text();
        const data=JSON.parse(text);
        if(!data || typeof data!=='object')throw new Error('Неверный формат файла журнала');
        const journal=data.orderJournal||data.journal||data;
        if(!journal || typeof journal!=='object')throw new Error('В файле не найден журнал заявок');
        const newJournal=new Map();
        for(const [row,entry] of Object.entries(journal)){
          newJournal.set(Number(row),entry);
        }
        const byKey=new Map();
        for(const [row,entry] of newJournal){
          if(entry && entry.sku){
            const k=entry.sku+'|'+(entry.warehouse||'');
            byKey.set(k,entry);
          }
        }
        state.orderJournal=newJournal;
        state.orderJournalByKey=byKey;
        applyEnvelopeToJournal(state);
        showToast(`Журнал заявок загружен: ${newJournal.size} записей`);
      } catch(err) {
        showToast(`Ошибка загрузки журнала: ${err.message}`);
      } finally {
        button.disabled=false;
        e.target.value='';
      }
    });
    el('btnExportRadar').addEventListener('click',async()=>{
      const button=el('btnExportRadar');button.disabled=true;
      try {
        if(!state.report)throw new Error('Сначала загрузите ведомость');
        renderOverstockView(state.report);
        const excelRows=state.overstockExportRows||[];
        if(!excelRows.length)throw new Error('В текущей выборке нет неликвидов');
        const res=await fetch('api/export/radar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({excelRows})});
        if(!res.ok){const data=await res.json();throw new Error(data.error||'Не удалось выгрузить радар');}
        const url=URL.createObjectURL(await res.blob()),link=document.createElement('a');
        const disposition=res.headers?.get('Content-Disposition')||'';
        const match=disposition.match(/filename\*=UTF-8''([^;]+)/i);
        link.href=url;link.download=match?decodeURIComponent(match[1]):`Неликвиды, ${new Date().toLocaleDateString('ru-RU')}.xlsx`;
        isDownloadingFile=true;document.body.appendChild(link);link.click();link.remove();
        setTimeout(()=>{URL.revokeObjectURL(url);isDownloadingFile=false;},1500);
        showToast(`Неликвиды выгружены: ${excelRows.length} позиций`);
      }catch(err){showToast(`Ошибка выгрузки радара: ${err.message}`);}
      finally{button.disabled=false;}
    });
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        exitComparison(true);
        state.activeTab = btn.dataset.tab;
        if(state.report)renderKPIs(state.report);
        if(state.activeTab === 'charts') window.SalesCharts?.update(state.report);
        if(state.activeTab === 'analytics') window.SalesCharts?.renderAnalytics?.();
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `view-${state.activeTab}`));
      });
    });
    document.getElementById('btnOverstockTab')?.addEventListener('click', () => {
      exitComparison(true);
      if(state.report)renderKPIs(state.report);
      switchTabUI('overstock');
    });

    document.querySelectorAll('.preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('.preset-chip').forEach((c) => c.classList.toggle('active', c === chip));
        const preset = chip.dataset.preset;
        el('chkOutlierFilter').checked = true;
        el('chkCrostonZ').checked = true;
        el('chkAdaptiveSLA').checked = true;
        el('inpBudgetCap').value = 0;

        if (preset === 'short') {
          el('inpHorizon').value = 14;
          el('inpLeadTime').value = 3;
          el('inpSafety').value = 10;
          state.planStartDate = '';
          el('selSeasonMode').value = 'hybrid';
          el('selRatingWindow').value = '6';
        } else if (preset === 'standard') {
          el('inpHorizon').value = 30;
          el('inpLeadTime').value = 4;
          el('inpSafety').value = 10;
          state.planStartDate = '';
          el('selSeasonMode').value = 'hybrid';
          el('selRatingWindow').value = '6';
        } else if (preset === 'budget5k') {
          el('inpHorizon').value = 30;
          el('inpLeadTime').value = 4;
          el('inpSafety').value = 10;
          el('inpBudgetCap').value = 5000;
          state.planStartDate = '';
          el('selSeasonMode').value = 'hybrid';
          el('selRatingWindow').value = '6';
        }
        scheduleRecalculate();
      });
    });

    let liveOverrideTimer = null;
    let overrideInFlight = Promise.resolve();

    const btnClear = el('btnClearDatabase');
    let clearConfirmBusy = false;
    const clearModal = el('clearConfirmModal');
    function closeClearConfirm() {
      if (clearConfirmBusy) return;
      clearModal.classList.add('hidden');
      btnClear.focus();
    }
    btnClear.addEventListener('click', e => {
      e.preventDefault();
      if (clearConfirmBusy || isClearingDatabase) return;
      clearModal.classList.remove('hidden');
      el('btnClearSaveCancel').focus();
    });
    el('btnClearSaveCancel').addEventListener('click', closeClearConfirm);
    clearModal.addEventListener('click', e => {
      if (e.target === clearModal) closeClearConfirm();
    });
    clearModal.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeClearConfirm(); }
      if (e.key === 'Tab') {
        const buttons = [...clearModal.querySelectorAll('button:not(:disabled)')];
        if (!buttons.length) { e.preventDefault(); return; }
        const index = buttons.indexOf(document.activeElement);
        const next = (index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        e.preventDefault(); buttons[next].focus();
      }
    });
    async function confirmClearDatabase(save) {
      if (clearConfirmBusy) return;
      if (state.isSavingDb) { showToast('Дождитесь завершения сохранения ведомости'); return; }
      clearConfirmBusy = true;
      btnClear.disabled = true;
      clearModal.querySelectorAll('button').forEach(btn => { btn.disabled = true; });
      try {
        if (save) {
          if (!(await saveProperties(false))) return;
          if (state.report && !(await saveDatabase('manual'))) return;
        }
        isClearingDatabase = true;
        state.clientEpoch += 1;
        clearTimeout(state.debounceTimer);
        clearTimeout(state.searchDebounceTimer);
        clearTimeout(liveOverrideTimer);
        if (vScrollRaf) { cancelAnimationFrame(vScrollRaf); vScrollRaf = null; }
        abortActiveRequests();
        await apiPost(`api/clear?t=${Date.now()}`, {}, { unabortable: true });
        resetUIToEmptyDatabase();
        clearModal.classList.add('hidden');
        showToast('Ведомость данных очищена');
      } catch (err) {
        showToast(`Не удалось очистить ведомость: ${err.message}`);
      } finally {
        isClearingDatabase = false;
        clearConfirmBusy = false;
        btnClear.disabled = false;
        clearModal.querySelectorAll('button').forEach(btn => { btn.disabled = false; });
        if (!clearModal.classList.contains('hidden')) el('btnClearSaveCancel').focus();
        else btnClear.focus();
      }
    }
    el('btnClearSaveYes').addEventListener('click', () => confirmClearDatabase(true));
    el('btnClearSaveNo').addEventListener('click', () => confirmClearDatabase(false));

    ['ovFltWarehouse', 'ovFltName', 'ovFltRating', 'ovFltSupplier'].forEach((id) => {
      el(id).addEventListener('change', () => {
        if (state.report) {renderOverstockView(state.report);renderKPIs(state.report);}
      });
    });
    el('ovInpSearch').addEventListener('input', () => {
      if (state.report) renderOverstockView(state.report);
    });
    el('btnResetOverstockFilters').addEventListener('click', () => {
      el('ovFltWarehouse').value = '';
      el('ovFltName').value = '';
      el('ovFltRating').value = '';
      el('ovFltSupplier').value = '';
      el('ovInpSearch').value = '';
      if (state.report) renderOverstockView(state.report);
    });

    el('stockSimilarityPercent').addEventListener('input',()=>{
      const input=el('stockSimilarityPercent');
      // Батч-62: поле текстовое (без нативного спиннера) — оставляем только цифры.
      if(/[^0-9-]/.test(input.value)||(input.value.indexOf('-')>0))input.value=(input.value.trim().startsWith('-')?'-':'')+input.value.replace(/\D/g,'');
      if(input.value==='')return;
      state.stockSimilarityPercent=Math.max(0,Math.min(100,Math.round(Number(input.value)||0)));input.value=state.stockSimilarityPercent;
      state.hasUnsavedChanges=true;hideWarehouseStock();
    });
    el('stockSimilarityPercent').addEventListener('change',()=>syncStockSearchControls());
    // Батч-59: явные стрелки вверх/вниз у «Совпадение, %» (нативный спиннер
    // в WebView не рисуется) — без обводки поля, значение меняется на ±1.
    document.querySelectorAll('[data-sim-step]').forEach(btn=>btn.addEventListener('click',e=>{
      e.preventDefault();e.stopPropagation();
      const input=el('stockSimilarityPercent');
      input.value=String(Math.max(0,Math.min(100,(Number(input.value)||0)+Number(btn.dataset.simStep))));
      input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
    }));
    el('btnStockHintsOff').addEventListener('click',event=>{event.stopPropagation();state.stockHintsDisabled=!state.stockHintsDisabled;state.hasUnsavedChanges=true;syncStockSearchControls();hideWarehouseStock();});
    el('btnStockSearchMode').addEventListener('click',()=>{if(state.stockHintsDisabled)return;state.stockSearchMode=state.stockSearchMode==='other'?'similar':'other';state.hasUnsavedChanges=true;syncStockSearchControls();hideWarehouseStock();});
    const stockPop=el('warehouseStockPopover');
    document.addEventListener('click',e=>{
      if(e.target.closest('[data-edit-name]'))return;
      const anchor=e.target.closest('[data-stock-row]');
      if(anchor){
        const row=Number(anchor.dataset.stockRow);
        if(stockPopoverPinnedRow===row){hideWarehouseStock();return;}
        cancelStockPopoverHide();showWarehouseStock(anchor);
        if(!stockPop.classList.contains('hidden'))stockPopoverPinnedRow=row;
      }else if(!stockPop.contains(e.target))hideWarehouseStock();
    });
    document.addEventListener('mouseover',e=>{
      if(e.target.closest('[data-edit-name]'))return;
      const anchor=e.target.closest('[data-stock-row]');
      if(anchor){cancelStockPopoverHide();if(stockPopoverPinnedRow===null && !anchor.contains(e.relatedTarget))showWarehouseStock(anchor);}
    });
    document.addEventListener('mouseout',e=>{
      if(e.target.closest('[data-edit-name]'))return;
      const anchor=e.target.closest('[data-stock-row]');
      if(anchor && !anchor.contains(e.relatedTarget) && !stockPop.contains(e.relatedTarget))scheduleStockPopoverHide();
    });
    document.addEventListener('focusin',e=>{if(e.target.closest('[data-edit-name]'))return;const anchor=e.target.closest('[data-stock-row]');if(anchor && stockPopoverPinnedRow===null){cancelStockPopoverHide();showWarehouseStock(anchor);}});
    document.addEventListener('focusout',e=>{if(e.target.closest('[data-edit-name]'))return;if(e.target.closest('[data-stock-row]') && !stockPop.contains(e.relatedTarget))scheduleStockPopoverHide();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape')hideWarehouseStock();});
    stockPop.addEventListener('mouseenter',cancelStockPopoverHide);
    stockPop.addEventListener('mouseleave',hideWarehouseStock);
    document.addEventListener('scroll',e=>{if(!stockPop.contains(e.target))hideWarehouseStock();},true);
    window.addEventListener('resize',hideWarehouseStock);

    document.addEventListener('click',e=>{const anchor=e.target.closest('[data-rating-row]');if(anchor)showRatingChartPopover(anchor,Number(anchor.dataset.ratingRow));});
    document.addEventListener('scroll',hideRatingChartPopover,true);
    window.addEventListener('resize',hideRatingChartPopover);
    // Всплывающий над рейтингом график продаж за 3 года и сортировка по столбцам во вкладке «Неликвиды»
    el('overstockContainer').addEventListener('mouseover', (e) => {
      const target = e.target.closest('[data-rating-row]');
      if (!target) {
        if (activePopoverRow !== null) hideRatingChartPopover();
        return;
      }
      showRatingChartPopover(target, Number(target.dataset.ratingRow));
    });

    el('overstockContainer').addEventListener('mouseleave', () => {
      hideRatingChartPopover();
    });

    el('overstockContainer').addEventListener('click', (e) => {
      const th = e.target.closest('thead th[data-ov-sort]');
      if (!th) return;
      if (state.justResizedColumn || e.target.closest('.col-resizer')) return;
      const key = th.dataset.ovSort;
      if (state.ovSortKey === key) {
        state.ovSortDir = state.ovSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.ovSortKey = key;
        state.ovSortDir = typeof state.report?.items?.[0]?.[key] === 'number' ? 'desc' : 'asc';
      }
      if (state.report) renderOverstockView(state.report);
    });

    function setParamsPanelVisible(opening) {
      if (opening && ++paramsClicks < 4) return;
      paramsClicks = 0;
      if (opening) {
        // Native alert blocks JS heartbeats and can shut down the desktop server.
        el('adminNoticeModal').classList.remove('hidden');
        el('btnAdminNoticeOk').focus();
      }
      // «Параметры» владеет только плашкой. Закрытие сворачивает и тело, но открытие
      // показывает тело лишь пока «Конфигурация» не управляла им самостоятельно.
      // Батч-59: при открытии «Параметров» режим «Конфигурация» по умолчанию свёрнут.
      const bodyOpen = false;
      syncPlanningChrome(opening, bodyOpen);
      if (state.report) state.hasUnsavedChanges = true;
    }
    function setPlanningBodyVisible(opening) {
      paramsBodyUserManaged = true;
      syncPlanningChrome(!el('paramsPanel').classList.contains('hidden'), opening);
    }
    el('btnToggleAdvanced').addEventListener('click', () => setParamsPanelVisible(el('paramsPanel').classList.contains('hidden')));
    el('btnConfigurePanel').addEventListener('click', () => setPlanningBodyVisible(el('paramsBody').classList.contains('hidden')));

    [
      'inpHorizon', 'inpLeadTime', 'inpSafety',
      'inpBudgetCap', 'inpMinSupplier', 'selSeasonMode', 'selRatingWindow',
      'selPackMultiple', 'selMinDisplay', 'chkOutlierFilter',
      'chkCrostonZ', 'chkAdaptiveSLA', 'chkNormalizeLast', 'chkWriteZeros',
    ].forEach((id) => {
      const node = el(id);
      node.addEventListener('change', scheduleRecalculate);
      if (node.tagName === 'INPUT' && node.type !== 'checkbox') {
        node.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            scheduleRecalculate();
          }
        });
      }
    });

    // Рекомендуемая строка: есть расчётный заказ, либо рейтинг 3+ при нулевом остатке.
    const isRecommendedRow=(it)=>Number(it.autoOrderQty)>0||(Number(it.salesSegment)>=2&&Number(it.closingStock)<=0);
    function highlightOrder(scope) {
      for(const it of state.report.items){
        if(!highlightMatches(it,scope.suppliers,scope.warehouses))continue;
        if(isRecommendedRow(it) && !state.staryoRows.has(it.excelRow) && !state.orderTransferRows.has(it.excelRow))state.highlightedOrderRows.add(it.excelRow);else state.highlightedOrderRows.delete(it.excelRow);
      }
      state.sortKey='finalOrderQty';state.sortDir='desc';
      refreshExcelTable();
    }
    // Б78: кружок «0» внутри «Подсветить заказ» — дополнительная подсветка
    // остатков 0 независимо ни от чего; клик не нажимает основную кнопку.
    el('btnHighlightZero')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.highlightZeroStock = !state.highlightZeroStock;
      const zeroBtn = el('btnHighlightZero');
      zeroBtn.classList.toggle('on', state.highlightZeroStock);
      zeroBtn.setAttribute('aria-pressed', String(state.highlightZeroStock));
      refreshExcelTable();
      showToast(state.highlightZeroStock ? 'Подсветка остатков 0 включена' : 'Подсветка остатков 0 выключена');
    });
    el('btnHighlightOrder').addEventListener('click',()=>{
      try {const scope=highlightScope();const rows=state.report.items.filter(it=>highlightMatches(it,scope.suppliers,scope.warehouses));if(rows.some(it=>state.highlightedOrderRows.has(it.excelRow))){for(const it of rows)state.highlightedOrderRows.delete(it.excelRow);refreshExcelTable();showToast('Подсветка заказа снята');}else{highlightOrder(scope);showToast('Рекомендации заказа подсвечены');}}catch(err){showToast(err.message);}
    });

    // Батч-55: отдельная кнопка «Подсказка» (бывший «+» у «Подсветить заказ») — при наведении курсора на
    // подсвеченную ячейку заказа (вся ячейка td.order-cell: паддинги,
    // qty-editor и сам input) справа появляется маленькое окно с
    // рекомендованным заказом (autoOrderQty — расчёт алгоритма
    // автозаказа). Состояние (orderHintActive/orderHintRow/
    // hideOrderHint) объявлено на верхнем уровне: его использует и
    // refreshExcelTable.
    function showOrderHint(cellEl) {
      if (!orderHintActive || !state.report) return;
      const input = cellEl.querySelector('input[data-qty-row]');
      if (!input) { hideOrderHint(); return; }
      const rowNum = Number(input.dataset.qtyRow);
      if (!state.highlightedOrderRows.has(rowNum)) { hideOrderHint(); return; }
      const it = state.rowMap.get(rowNum) || state.report.items.find((x) => x.excelRow === rowNum);
      if (!it) return;
      const pop = el('orderHintPopover');
      if (orderHintRow === rowNum && !pop.classList.contains('hidden')) return;
      orderHintRow = rowNum;
      // Подсвеченная строка не должна показывать нуль: рекомендация
      // алгоритма автозаказа, при нуле — фактическое количество в
      // заказе; если рекомендации нет совсем — окошко не показывается.
      const recAuto = Math.round(it.autoOrderQty || 0);
      const rec = recAuto > 0 ? recAuto : Math.round(it.finalOrderQty || 0);
      if (rec <= 0) { hideOrderHint(); return; }
      pop.textContent = fmtInt(rec);
      pop.classList.remove('hidden');
      const rect = cellEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.right + 8, window.innerWidth - pop.offsetWidth - 8));
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(8, Math.min(rect.top + (rect.height - pop.offsetHeight) / 2, window.innerHeight - pop.offsetHeight - 8))}px`;
    }
    el('btnOrderHint').addEventListener('click', () => {
      if (!orderHintActive && !(state.report && state.highlightedOrderRows.size > 0)) {
        showToast('Сначала включите «Подсветить заказ»');
        return;
      }
      orderHintActive = !orderHintActive;
      const button = el('btnOrderHint');
      button.textContent = orderHintActive ? 'Подсказка ✓' : 'Подсказка';
      button.setAttribute('aria-pressed', String(orderHintActive));
      button.classList.toggle('btn-active-toggle', orderHintActive);
      if (!orderHintActive) { hideOrderHint(); showToast('Подсказка выключена'); }
      else showToast('Наведите курсор на подсвеченную ячейку заказа');
    });
    el('tableBody').addEventListener('mouseover', (e) => {
      // Б70: при навигации стрелками таблица едет под неподвижной мышью, и
      // браузер шлёт «мышиные» события от прокрутки — они не должны гасить
      // подсказку текущей строки (иначе она умирала после первого экрана).
      if (kbdNavActive) return;
      const cell = e.target.closest && e.target.closest('td.order-cell');
      if (!cell) { if (orderHintRow !== null) hideOrderHint(); return; }
      showOrderHint(cell);
    });
    el('tableBody').addEventListener('mouseout', (e) => {
      if (kbdNavActive) return; // Б70: см. mouseover выше.
      if (orderHintRow === null) return;
      if (!(e.target && e.target.closest && e.target.closest('td.order-cell'))) return;
      const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('td.order-cell') : null;
      if (to !== e.target.closest('td.order-cell')) hideOrderHint();
    });
    // Батч-67: «Подсказка» следует за фокусом — при клавиатурной навигации
    // стрелками ↑/↓ по колонке «Заказ» (и при клике в окошко) окошко
    // показывается для текущей строки без наведения мыши.
    let hintNavTimer = 0;
    el('tableBody').addEventListener('focusin', (e) => {
      const inp = e.target.closest && e.target.closest('input[data-qty-row]');
      if (!inp) return;
      const cell = inp.closest('td.order-cell');
      if (!cell) return;
      // Б76: в быстром потоке шагов (зажатая стрелка) подсказку не
      // перемеряем на каждой строке — покажем для текущей на паузе.
      // Одиночный шаг — сразу, как раньше.
      if (kbdNavActive && kbdNavBurstSteps >= 3) {
        clearTimeout(hintNavTimer);
        hintNavTimer = setTimeout(() => {
          const ae = document.activeElement;
          const ac = ae && ae.closest ? ae.closest('td.order-cell') : null;
          if (ac) showOrderHint(ac);
        }, 160);
        return;
      }
      showOrderHint(cell);
    });
    el('tableScrollContainer').addEventListener('scroll', () => {
      // Прокрутка от клавиатурной навигации не гасит подсказку текущей строки.
      const ae = document.activeElement;
      if (ae && ae.matches && ae.matches('input[data-qty-row]') && Number(ae.dataset.qtyRow) === orderHintRow) return;
      if (orderHintRow !== null) hideOrderHint();
    }, { passive: true });
    // «Загрузить заказ» (батч-36): файл заказа -> значения столбца «Заказ» ведомости.
    el('btnImportOrder').addEventListener('click', () => { el('orderImportInput').click(); });
    el('btnExportTransferOrder').addEventListener('click', async () => {
      const button = el('btnExportTransferOrder');
      button.disabled = true;
      try {
        if (!state.report) throw new Error('Сначала загрузите ведомость');
        const rows = [...state.orderTransferRows];
        if (rows.length === 0) throw new Error('Нет строк с пометкой «преброс»');
        const response = await fetch('api/export/transfer-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ excelRows: rows }),
        });
        const blob = await response.blob();
        if (!response.ok) {
          const text = await blob.text();
          throw new Error(text || 'Ошибка экспорта переброс');
        }
        const url = URL.createObjectURL(blob);
        const disposition = response.headers.get('Content-Disposition') || '';
        let fileName = 'Переброс.xlsx';
        const m = disposition.match(/filename[^;=\n]*=([^;]*)/);
        if (m) fileName = m[1].replace(/^["']|["']$/g, '');
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast(`Переброс экспортирован: ${rows.length} строк`);
      } catch (err) {
        showToast(`Ошибка экспорта переброс: ${err.message}`);
      } finally {
        button.disabled = false;
      }
    });
    el('orderImportInput').addEventListener('change', async (e) => {
      const input = e.target;
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      const button = el('btnImportOrder');
      button.disabled = true;
      try {
        if (!state.report) throw new Error('Сначала загрузите ведомость');
        const form = new FormData();
        form.append('file', file);
        const response = await fetch('api/import/order', { method: 'POST', body: form });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Ошибка загрузки заказа');
        // Ответ сервера — конверт состояния в корне (как у пересчёта параметров).
        applyEnvelope(result);
        const sum = result.importSummary || {};
        let msg = `Заказ загружен: применено ${sum.applied ?? 0}`;
        if (sum.cleared) msg += `, обнулено ${sum.cleared}`;
        if (sum.unmatched?.length) msg += `, не сопоставлено ${sum.unmatched.length}${sum.total ? ` из ${sum.total}` : ''}`;
        if (sum.unmatched?.length) msg += `. Не сопоставлено: ${sum.unmatched.slice(0, 3).join('; ')}${sum.unmatched.length > 3 ? '…' : ''}`;
        showToast(msg);
      } catch (err) {
        showToast(err.message);
      } finally {
        button.disabled = false;
      }
    });
    el('btnResetParams').addEventListener('click', async () => {
      state.planStartDate = '';
      const env = await apiPost('api/params', {
        planStartDate: '',
        normalizePartialLast: true,
        horizonDays: 20,
        leadTimeDays: 4,
        safetyStockPct: 5,
        seasonMode: 'hybrid',
        recencyDecay: 0.65,
        shrinkageK: 12,
        minDisplayStock: 0,
        rounding: 'nearest',
        writeZeroValues: true,
        columnHeader: 'К закупкам',
        outlierFilter: true,
        useCrostonZ: true,
        adaptiveSafetySLA: true,
        budgetCap: 0,
        minSupplierOrder: 50,
        packMultiple: 1,
      });
      applyEnvelope(env);
      showToast('Восстановлены настройки по умолчанию');
    });

    // Интерактивный поиск по номенклатуре по мере ввода каждого символа (мгновенно в таблице + выпадающий список с галочками)
    const runInteractiveNameSearch = (openMenu = true) => {
      state.page = 1;
      state.searchNameLimit = 300;
      recomputeFilteredList();
      renderTable();
      if (openMenu && state.report) {
        closeAllMultiSelectMenus('searchName');
        el('supplierDropdownMenu')?.classList.add('hidden');
        const qVal = (el('inpSearch')?.value || '').trim();
        if (qVal.length > 0) {
          el('ddSearchNameMenu')?.classList.remove('hidden');
          renderSearchNameDropdown();
        } else {
          el('ddSearchNameMenu')?.classList.add('hidden');
        }
      }
    };

    // Батч-66: поля поиска в шапке столбца «Номенклатура» больше нет
    // (убрано по требованию пользователя) — поиск по номенклатуре остался
    // в фильтре столбца (кнопка ▾ -> поле «Поиск»).
    el('btnSearchNameDropdown').addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = el('ddSearchNameMenu');
      if (!menu) return;
      const isHidden = menu.classList.toggle('hidden');
      if (!isHidden) {
        closeAllMultiSelectMenus('searchName');
        el('supplierDropdownMenu')?.classList.add('hidden');
        if (state.report) renderSearchNameDropdown();
      }
    });
    el('ddSearchNameMenu').addEventListener('change', (e) => {
      const chk = e.target.closest('input[data-search-name-check]');
      if (!chk) return;
      if (chk.checked) {
        state.msFilters.nomenclature.add(chk.value);
      } else {
        state.msFilters.nomenclature.delete(chk.value);
      }
      chk.closest('.supplier-dd-row')?.classList.toggle('active-filter', chk.checked);
      syncMultiSelectLabels();
      recomputeFilteredList();
      renderTable();
    });
    el('ddSearchNameMenu').addEventListener('click', (e) => {
      if (e.target.id === 'btnSearchNameMore') {
        state.searchNameLimit = (state.searchNameLimit || 300) + 500;
        renderSearchNameDropdown();
      }
    });
    el('btnSearchCheckAll').addEventListener('click', (e) => {
      e.stopPropagation();
      const q = (el('inpSearch')?.value || '').trim().toLowerCase();
      const opts = state.msOptions.nomenclature || [];
      for (const o of opts) {
        if (!q || o.searchLC.includes(q)) {
          state.msFilters.nomenclature.add(o.value);
        }
      }
      renderSearchNameDropdown();
      syncMultiSelectLabels();
      recomputeFilteredList();
      renderTable();
    });
    el('btnSearchUncheckAll').addEventListener('click', (e) => {
      e.stopPropagation();
      state.msFilters.nomenclature.clear();
      if (el('inpSearch')) el('inpSearch').value = '';
      renderSearchNameDropdown();
      syncMultiSelectLabels();
      recomputeFilteredList();
      renderTable();
    });

    // Обработчики всех выпадающих списков с галочками на горизонтальной плашке
    const applyAfterMultiSelectChange = (changedKey) => {
      state.page = 1;
      if (state.report && changedKey === 'warehouse') {
        // Смена склада влияет на состав поставщиков и каскадные счётчики.
        // Остальные фильтры не меняют свои варианты; обновим их при открытии,
        // чтобы не пересчитывать всю ведомость при каждом нажатии галочки.
        populateFilterDropdowns(state.report);
        renderKPIs(state.report);
      } else {
        syncMultiSelectLabels();
        renderMultiSelectMenu(changedKey);
      }
      recomputeFilteredList();
      renderTable();
    };

    document.querySelectorAll('[data-ms-trigger]').forEach((trig) => {
      trig.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = trig.dataset.msTrigger;
        const meta = MS_META[key];
        const menu = meta ? el(meta.menuId) : null;
        if (!menu) return;
        const isHidden = menu.classList.toggle('hidden');
        trig.setAttribute('aria-expanded', String(!isHidden));
        if (!isHidden) {
          closeAllMultiSelectMenus(key);
          el('supplierDropdownMenu')?.classList.add('hidden');
          state.msLimits[key] = 500;
          if (state.report) populateFilterDropdowns(state.report);
          renderMultiSelectMenu(key);
          fitFloatingMenu(menu,trig);
          const sInp = menu.querySelector('[data-ms-search]');
          if (sInp) requestAnimationFrame(() => sInp.focus());
        }
      });
    });

    document.querySelectorAll('[data-ms-search]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.msSearch;
        state.msLimits[key] = 500;
        renderMultiSelectMenu(key);
      });
    });

    document.querySelectorAll('[data-ms-all]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = btn.dataset.msAll;
        const q = (document.querySelector(`[data-ms-search="${key}"]`)?.value || '').trim().toLowerCase();
        for (const o of (state.msOptions[key] || [])) {
          if (!q || o.searchLC.includes(q)) {
            state.msFilters[key].add(o.value);
          }
        }
        applyAfterMultiSelectChange(key);
      });
    });

    document.querySelectorAll('[data-ms-none]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = btn.dataset.msNone;
        const q = (document.querySelector(`[data-ms-search="${key}"]`)?.value || '').trim().toLowerCase();
        if (!q) {
          state.msFilters[key].clear();
        } else {
          for (const o of (state.msOptions[key] || [])) {
            if (o.searchLC.includes(q)) {
              state.msFilters[key].delete(o.value);
            }
          }
        }
        applyAfterMultiSelectChange(key);
      });
    });

    el('legacyFilterState')?.addEventListener('change', (e) => {
      const chk = e.target.closest('input[data-ms-check]');
      if (!chk) return;
      const key = chk.dataset.msCheck;
      if (chk.checked) {
        state.msFilters[key].add(chk.value);
      } else {
        state.msFilters[key].delete(chk.value);
      }
      applyAfterMultiSelectChange(key);
    });

    el('legacyFilterState')?.addEventListener('click', (e) => {
      const moreBtn = e.target.closest('[data-ms-more]');
      if (!moreBtn) return;
      e.stopPropagation();
      const key = moreBtn.dataset.msMore;
      state.msLimits[key] = (state.msLimits[key] || 500) + 500;
      renderMultiSelectMenu(key);
    });

    el('fltSupplier').addEventListener('change', () => {
      const anchor=captureTableAnchor();
      state.page = 1;
      if (state.report) {
        populateFilterDropdowns(state.report);
      }
      recomputeFilteredList();
      if (state.report) renderKPIs(state.report);
      renderTable();
      restoreTableAnchor(anchor);
    });

    // Кастомный выпадающий список «Все поставщики» с обнулением автозаполнения заказа по избранным поставщикам
    const closeSupplierDropdown = () => {
      const menu = el('supplierDropdownMenu');
      const trig = el('btnSupplierDropdown');
      if (menu && !menu.classList.contains('hidden')) {
        menu.classList.add('hidden');
        trig?.setAttribute('aria-expanded', 'false');
      }
    };

    el('btnSupplierDropdown').addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = el('supplierDropdownMenu');
      const isHidden = menu.classList.toggle('hidden');
      el('btnSupplierDropdown').setAttribute('aria-expanded', String(!isHidden));
      if (!isHidden) {
        if (state.report) populateFilterDropdowns(state.report);
        fitFloatingMenu(menu,el('btnSupplierDropdown'));
        requestAnimationFrame(() => el('inpSupplierFilter')?.focus());
      }
    });

    el('inpSupplierFilter').addEventListener('input', () => {
      if (state.report) populateFilterDropdowns(state.report);
    });

    const refreshAfterSupplierCheckChange = () => {
      syncSelectedSuppliersToServer();
      if (!state.report) return;
      populateFilterDropdowns(state.report);
      renderKPIs(state.report);
      renderSuppliersView(state.report);
    };

    el('supplierDropdownList').addEventListener('change', (e) => {
      const chk = e.target.closest('input[data-sup-check]');
      if (!chk) return;
      const sup = normalizeSupName(chk.dataset.supCheck);
      if (chk.checked) {
        state.checkedSuppliers.add(sup);
      } else {
        state.checkedSuppliers.delete(sup);
      }
      refreshAfterSupplierCheckChange();
    });

    el('supplierDropdownList').addEventListener('click', (e) => {
      const selBtn = e.target.closest('[data-sup-select]');
      if (selBtn) {
        el('fltSupplier').value = selBtn.dataset.supSelect || '';
        el('fltSupplier').dispatchEvent(new Event('change'));
        closeSupplierDropdown();
      }
    });

    el('btnCheckAllSuppliers').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!state.report) return;
      const whSet = state.msFilters.warehouse;
      const q = (el('inpSupplierFilter')?.value || '').trim().toLowerCase();
      for (const s of state.report.suppliers) {
        if (whSet.size > 0 && !whSet.has(s.warehouse)) continue;
        if (q && !s.supplier.toLowerCase().includes(q)) continue;
        state.checkedSuppliers.add(normalizeSupName(s.supplier));
      }
      refreshAfterSupplierCheckChange();
    });

    el('btnUncheckAllSuppliers').addEventListener('click', (e) => {
      e.stopPropagation();
      const whSet = state.msFilters.warehouse;
      const q = (el('inpSupplierFilter')?.value || '').trim().toLowerCase();
      if (whSet.size === 0 && !q) {
        state.checkedSuppliers.clear();
      } else if (state.report) {
        for (const s of state.report.suppliers) {
          if (whSet.size > 0 && !whSet.has(s.warehouse)) continue;
          if (q && !s.supplier.toLowerCase().includes(q)) continue;
          state.checkedSuppliers.delete(normalizeSupName(s.supplier));
        }
      }
      refreshAfterSupplierCheckChange();
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#supplierDropdown')) {
        closeSupplierDropdown();
        const dropdown = el('supplierDropdown');
        if (dropdown.classList.contains('budget-suppliers-popover')) {
          dropdown.classList.remove('budget-suppliers-popover');
          el('legacyFilterState').appendChild(dropdown);
        }
      }
      if (!e.target.closest('.ms-dropdown')) {
        for (const [key, meta] of Object.entries(MS_META)) {
          const menu = el(meta.menuId);
          const trig = document.querySelector(`[data-ms-trigger="${key}"]`);
          if (menu && !menu.classList.contains('hidden')) {
            menu.classList.add('hidden');
            trig?.setAttribute('aria-expanded', 'false');
          }
        }
      }
      if (!e.target.closest('#searchNameCombo')) {
        el('ddSearchNameMenu')?.classList.add('hidden');
      }
    });

    document.querySelectorAll('#itemsTable thead th[data-sort]').forEach((th) => {
      th.addEventListener('click', (e) => {
        if (state.justResizedColumn || e.target.closest('.col-resizer, .th-filter-btn, input')) return;
        const key = th.dataset.sort;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortKey = key;
          state.sortDir = (key === '_staryoChecked' || typeof state.report?.items?.[0]?.[key] === 'number') ? 'desc' : 'asc';
        }
        recomputeFilteredList();
        renderTable();
      });
    });

    el('tableBody').addEventListener('click', async (e) => {
      const plusCell = e.target.closest('td.plus-cell');
      if (plusCell) {
        const plusChk = plusCell.querySelector('input[data-plus-row]');
        if (plusChk && e.target !== plusChk) {
          plusChk.checked = !plusChk.checked;
          plusChk.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return;
      }
      const tr = e.target.closest('tr[data-row]');
      if (tr) {
        state.selectedExcelRow = Number(tr.dataset.row);
        // Батч-56: подсвечена всегда только одна текущая строка.
        el('tableBody').querySelectorAll('tr.selected-row').forEach(n=>{if(n!==tr)n.classList.remove('selected-row');});
        tr.classList.add('selected-row');
        renderCurrentSupplier();
      }
    });

    // Всплывающий над рейтингом график продаж за последние 3 года при наведении курсора на цифру рейтинга
    el('tableBody').addEventListener('mouseover', (e) => {
      const target = e.target.closest('[data-rating-row]');
      if (!target) {
        if (activePopoverRow !== null) hideRatingChartPopover();
        return;
      }
      showRatingChartPopover(target, Number(target.dataset.ratingRow));
    });

    el('tableBody').addEventListener('mouseleave', () => {
      hideRatingChartPopover();
    });

    const onVirtualScroll = () => {
      if (activePopoverRow !== null) hideRatingChartPopover();
      if (state.activeTab !== 'table' || state.filteredItems.length <= VIRTUAL_THRESHOLD) return;
      if (vScrollRaf) return;
      vScrollRaf = requestAnimationFrame(() => {
        vScrollRaf = null;
        renderTableBodyWindow(false);
      });
    };
    el('tableScrollContainer').addEventListener('scroll', onVirtualScroll, { passive: true });
    window.addEventListener('resize', onVirtualScroll, { passive: true });

    async function pushOverrideToServer(rowNum, val, silent = false, isTransfer = false) {
      if (isClearingDatabase || !state.report) { state.pendingOverrides.delete(rowNum); return; }
      const reqEpoch = state.clientEpoch;
      state.pendingOverrides.set(rowNum, val);
      const done = (async () => {
      try {
        // Неабортируемо: сброс активных запросов (загрузка ведомости/эталона) не должен
        // оставлять количество несохранённым — иначе блокируется «Очистить» у поставщика.
        const env = await apiPost('api/override', { excelRow: rowNum, value: val, transfer: isTransfer }, { unabortable: true });
        if (state.pendingOverrides.get(rowNum) === val) {
          state.pendingOverrides.delete(rowNum);
        }
        if (reqEpoch !== state.clientEpoch) return;
        if (silent) {
          if (env.report) {
            state.report = env.report;
            indexReportItems(state.report);
            if (state.pendingOverrides.size > 0) {
              for (const [r, q] of state.pendingOverrides.entries()) {
                const t = state.rowMap.get(r);
                if (t) {
                  t.finalOrderQty = q;
                  t.manualOverride = q;
                }
              }
            }
            // Б82: отображаемый список обязан подхватить свежие количества
            // нового отчёта, иначе перерисовка после прокрутки теряет заказ.
            syncFilteredItemsFromReport();
            // Тихий коммит не гоняет пять тяжёлых проходов синхронно —
            // сводки/KPI/подвал/поставщики обновляются отложенно.
            scheduleRowSummaryRefresh();
          }
        } else {
          applyEnvelope(env);
          showToast(`Заказ обновлён: ${fmtInt(val)}`);
        }
      } catch (err) {
        if (state.pendingOverrides.get(rowNum) === val) state.pendingOverrides.delete(rowNum);
        if (err?.name === 'AbortError' || reqEpoch !== state.clientEpoch) return;
        showToast(err.message);
      }
      })();
      overrideInFlight = done;
      try { await done; } finally { if (overrideInFlight === done) overrideInFlight = Promise.resolve(); }
    }

    // Перед автоматическим действием («Очистить» у поставщика; кнопка «Сделать автозаказ» убрана в батче-55)
    // даём введённому количеству сохраниться: ждём завершения отложенных запросов
    // api/override в пределах короткого бюджета, вместо мгновенной блокировки кнопки.
    async function flushQtyEdits(budgetMs = 5000) {
      const deadline = Date.now() + budgetMs;
      for (;;) {
        const dirtyInp = document.querySelector('input[data-qty-row][data-dirty="1"]');
        if (dirtyInp) { clearTimeout(liveOverrideTimer); commitQtyOverride(dirtyInp).catch(() => {}); }
        if (!state.pendingOverrides.size && !document.querySelector('input[data-qty-row][data-dirty="1"]')) return true;
        if (Date.now() > deadline) return false;
        await Promise.race([overrideInFlight.catch(() => {}), new Promise((r) => setTimeout(r, 100))]);
      }
    }
    qtyEditsFlusher = flushQtyEdits;

    // Подмена поставщика в отдельной строке: «+» в ячейке «Поставщик» открывает
    // простой перечень поставщиков ведомости (только имена, без сумм и галочек).
    let supplierSwapRow = null;
    let supplierSwapNames = [];
    let supplierSwapChoice = null;
    function syncSupplierSwapOk() {
      const ok = el('supplierSwapOk');
      if (ok) ok.disabled = supplierSwapChoice === null;
    }
    function hideSupplierSwapPopover() {
      supplierSwapRow = null;
      supplierSwapChoice = null;
      syncSupplierSwapOk();
      const pop = el('supplierSwapPopover');
      pop.classList.add('hidden');
      pop.setAttribute('aria-hidden', 'true');
    }
    function renderSupplierSwapList() {
      const q = el('supplierSwapSearch').value.trim().toLowerCase();
      const current = supplierSwapRow !== null ? (state.rowMap.get(supplierSwapRow)?.supplier ?? state.report?.items?.find((it) => it.excelRow === supplierSwapRow)?.supplier ?? '') : '';
      const filtered = supplierSwapNames.filter((n) => n.toLowerCase() !== String(current || '').trim().toLowerCase() && (!q || n.toLowerCase().includes(q)));
      const list = el('supplierSwapList');
      list.innerHTML = filtered.length
        ? filtered.map((n) => `<button type="button" class="ssp-item${n === supplierSwapChoice ? ' ssp-selected' : ''}" role="option" aria-selected="${n === supplierSwapChoice}" data-ssp-supplier="${esc(n)}" title="${esc(n)}">${esc(n)}</button>`).join('')
        : '<div class="ssp-empty">Поставщик не найден</div>';
    }
    function openSupplierSwapPopover(row, anchor) {
      const items = state.report?.items || [];
      supplierSwapNames = [...new Set([...items.map((it) => String(it.supplier || '').trim()).filter(Boolean), ...Object.values(state.supplierOriginals || {}).map((n) => String(n || '').trim()).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'ru'));
      supplierSwapChoice = null;
      syncSupplierSwapOk();
      supplierSwapRow = row;
      el('supplierSwapSearch').value = '';
      renderSupplierSwapList();
      const pop = el('supplierSwapPopover');
      pop.classList.remove('hidden');
      pop.setAttribute('aria-hidden', 'false');
      const rect = anchor.getBoundingClientRect();
      const width = 280, margin = 8, maxH = 320;
      let left = rect.right + margin;
      if (left + width > window.innerWidth - margin) left = Math.max(margin, rect.left - width - margin);
      let top = rect.bottom + 4;
      if (top + maxH > window.innerHeight - margin) top = Math.max(margin, Math.max(0, rect.top - maxH - 4));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
      el('supplierSwapList').style.maxHeight = `${Math.max(120, Math.min(260, window.innerHeight - top - 70))}px`;
      el('supplierSwapSearch').focus();
    }
    el('tableBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-supswap-row]');
      if (!btn) return;
      const row = Number(btn.dataset.supswapRow);
      if (supplierSwapRow === row) hideSupplierSwapPopover();
      else openSupplierSwapPopover(row, btn);
    });
    el('supplierSwapSearch').addEventListener('input', renderSupplierSwapList);
    function applySupplierSwap(row, supplier) {
      const epoch = state.clientEpoch;
      return (async () => {
        try {
          const env = await apiPost('api/supplier-override', { excelRow: row, supplier });
          if (epoch !== state.clientEpoch) return;
          hideSupplierSwapPopover();
          applyEnvelope(env);
          refreshExcelTable();
          showToast(`Поставщик заменён: ${supplier}`);
        } catch (err) {
          showToast(err.message);
        }
      })();
    }
    // Батч-37: клик по поставщику выбирает его (подсветка), «ОК» применяет;
    // двойной клик — быстрое применение; Esc/клик мимо закрывают без изменений.
    el('supplierSwapList').addEventListener('click', (e) => {
      const item = e.target.closest('[data-ssp-supplier]');
      if (!item || supplierSwapRow === null) return;
      supplierSwapChoice = item.dataset.sspSupplier;
      // Подсветка БЕЗ пересборки списка: перерисовка innerHTML отрывает кликнутый
      // элемент от DOM, и document-обработчик «клик мимо» закрывал окно (батч-37).
      for (const it of el('supplierSwapList').querySelectorAll('.ssp-item')) {
        const on = it.dataset.sspSupplier === supplierSwapChoice;
        it.classList.toggle('ssp-selected', on);
        it.setAttribute('aria-selected', String(on));
      }
      syncSupplierSwapOk();
    });
    el('supplierSwapList').addEventListener('dblclick', (e) => {
      const item = e.target.closest('[data-ssp-supplier]');
      if (!item || supplierSwapRow === null) return;
      applySupplierSwap(supplierSwapRow, item.dataset.sspSupplier);
    });
    el('supplierSwapOk').addEventListener('click', () => {
      if (supplierSwapRow !== null && supplierSwapChoice !== null) applySupplierSwap(supplierSwapRow, supplierSwapChoice);
    });
    document.addEventListener('click', (e) => {
      if (supplierSwapRow !== null && !e.target.closest('#supplierSwapPopover') && !e.target.closest('[data-supswap-row]')) hideSupplierSwapPopover();
    });
    // Батч-36: прокрутка ВНУТРИ окна выбора поставщика не закрывает его
    // (список длинный — без прокрутки до поставщика не добраться).
    document.addEventListener('scroll', (e) => {
      if (supplierSwapRow === null) return;
      if (e.target && e.target.closest && e.target.closest('#supplierSwapPopover')) return;
      hideSupplierSwapPopover();
    }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && supplierSwapRow !== null) { hideSupplierSwapPopover(); } });

    function updateRowSumLive(rowNum, qty, text) {
      delete state.autoFilledQuantities[rowNum];
      if (!state.report?.items) return;
      const it = state.rowMap.get(rowNum) || state.report.items.find((x) => x.excelRow === rowNum);
      if (!it) return;
      const lineSum = calcLineSum(qty, it.purchasePrice);
      // Подсветка ячейки остаётся при проставлении заказа вручную.
      it.finalOrderQty = qty;
      supplierSumsDirty = true;
      it.orderCost = lineSum;
      // Б82: та же строка в отображаемом списке может быть другим объектом
      // (после тихой замены отчёта) — обновляем и её, чтобы перерисовка
      // после прокрутки не показала пустую ячейку.
      const filteredEntry = state.filteredItems[filteredIndexOf(rowNum)];
      if (filteredEntry && filteredEntry !== it) {
        filteredEntry.finalOrderQty = qty;
        filteredEntry.orderCost = lineSum;
      }

      const tbody = el('tableBody');
      const sumCell = tbody?.querySelector(`td[data-sum-row="${rowNum}"]`);
      if (sumCell) {
        sumCell.textContent = fmtMoney(lineSum);
        sumCell.style.fontWeight = lineSum > 0 ? '700' : '400';
      }
      const inp = tbody?.querySelector(`input[data-qty-row="${rowNum}"]`);
      if (inp) {
        inp.classList.toggle('has-order', qty > 0);
        if (text !== undefined) inp.value = text;
      }

      scheduleRowSummaryRefresh();
    }
    // Тяжёлые пересчёты (своды, дропдауны, KPI, подвал, поставщики) — с дебаунсом:
    // по каждому нажатию клавиши они тормозили ввод при большой ведомости.
    let rowSummaryTimer = null;
    function scheduleRowSummaryRefresh() {
      if (rowSummaryTimer) return;
      rowSummaryTimer = setTimeout(() => {
        rowSummaryTimer = null;
        if (!state.report) return;
        recomputeReportSummaries(state.report);
        populateFilterDropdowns(state.report);
        renderKPIs(state.report);
        renderTableFooter();
      }, 250);
    }

    async function commitQtyOverride(inp) {
      if (isClearingDatabase || !inp || inp.dataset.dirty !== '1') return;
      clearTimeout(liveOverrideTimer);
      inp.dataset.dirty = '0';
      const rowNum = Number(inp.dataset.qtyRow);
      const val = parseQtyInput(inp.value);
      const isTransfer = state.orderTransferRows.has(rowNum);
      inp.value = isTransfer?'преброс':val===0?'':fmtInt(val);
      state.selectedExcelRow = rowNum;
      renderCurrentSupplier();
      const useFastSilent = (Number(state.report?.params?.budgetCap) || 0) <= 0;
      if (useFastSilent) {
        // Подсветка остаётся и после подтверждения заказа.
        await pushOverrideToServer(rowNum, val, true, isTransfer);
        showToast(`Заказ обновлён: ${isTransfer?'преброс':fmtInt(val)}`);
      } else {
        await pushOverrideToServer(rowNum, val, false, isTransfer);
      }
    }

    // Автоматическое удаление старого значения в поле «Заказ» при начале ввода новых данных
    el('tableBody').addEventListener('focusin', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      state.selectedExcelRow = Number(inp.dataset.qtyRow);
      // Батч-56: при вводе заказа подсветка сразу переходит на текущую
      // строку, предыдущая не «висит» подсвеченной.
      const tr = inp.closest('tr[data-row]');
      el('tableBody').querySelectorAll('tr.selected-row').forEach(n=>{if(n!==tr)n.classList.remove('selected-row');});
      if (tr) tr.classList.add('selected-row');
      renderCurrentSupplier();
      inp.dataset.origVal = inp.value;
      inp.dataset.origQty = String(parseQtyInput(inp.value));
      inp.dataset.freshEdit = '1';
      inp.dataset.dirty = '0';
      inp.select();
    });

    // Батч-58: подсветка строки следует за курсором — при движении мыши
    // подсвечена только строка под курсором; предыдущая (в том числе та,
    // где только что вводили заказ) сразу гаснет.
    el('tableBody').addEventListener('mouseover', (e) => {
      if (kbdNavActive) return; // Б68: полоса мыши погашена при навигации стрелками.
      const tr = e.target.closest && e.target.closest('tr[data-row]');
      if (!tr || tr.classList.contains('selected-row')) return;
      el('tableBody').querySelectorAll('tr.selected-row').forEach(n=>n.classList.remove('selected-row'));
      tr.classList.add('selected-row');
      state.selectedExcelRow = Number(tr.dataset.row);
      renderCurrentSupplier();
    });

    el('tableBody').addEventListener('mouseup', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      if (inp.dataset.freshEdit === '1') {
        e.preventDefault();
        inp.select();
      }
    });

    el('tableBody').addEventListener('paste', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      if (inp.dataset.freshEdit === '1') {
        inp.value = '';
        inp.dataset.freshEdit = '0';
      }
      inp.dataset.dirty = '1';
    });

    // Батч-68: при движении стрелками ↑/↓ полоса под курсором мыши
    // временно гаснет: hover-подсветка отключена, мышь не перехватывает
    // текущую строку, пока курсор реально не двинется или не кликнет.
    // Координаты сравниваются, чтобы «мышиные» события от прокрутки под
    // неподвижным курсором режим не сбрасывали.
    let kbdNavActive=false;
    let lastMouseX=null,lastMouseY=null;
    const setKbdNav=(on)=>{kbdNavActive=on;el('tableScrollContainer')?.classList.toggle('kbd-nav-strip-off',on);};
    document.addEventListener('mousemove',(e)=>{
      const moved=lastMouseX!==e.clientX||lastMouseY!==e.clientY;
      lastMouseX=e.clientX;lastMouseY=e.clientY;
      if(!kbdNavActive||!moved)return;
      setKbdNav(false);
      const tr=e.target&&e.target.closest?e.target.closest('#tableBody tr[data-row]'):null;
      if(tr){
        el('tableBody').querySelectorAll('tr.selected-row').forEach(n=>{if(n!==tr)n.classList.remove('selected-row');});
        tr.classList.add('selected-row');
        state.selectedExcelRow=Number(tr.dataset.row);
        renderCurrentSupplier();
      }
    });
    document.addEventListener('mousedown',(e)=>{lastMouseX=e.clientX;lastMouseY=e.clientY;if(kbdNavActive)setKbdNav(false);});

    // Б75: накопленные повторами шаги стрелок — один фокус-переход за кадр.
    let kbdNavPendingIdx = null;
    let kbdNavRaf = 0;
    function queueKbdNavStep(inp, step) {
      if (kbdNavPendingIdx === null) {
        const idx = filteredIndexOf(Number(inp.dataset.qtyRow));
        if (idx < 0) return;
        kbdNavPendingIdx = idx;
      }
      kbdNavPendingIdx = Math.max(0, Math.min(state.filteredItems.length - 1, kbdNavPendingIdx + step));
      if (!kbdNavRaf) {
        kbdNavRaf = requestAnimationFrame(() => {
          kbdNavRaf = 0;
          const idx = kbdNavPendingIdx;
          kbdNavPendingIdx = null;
          const target = idx !== null ? state.filteredItems[idx] : null;
          if (target) focusQtyRow(target.excelRow);
        });
      }
    }

    // Батч-66/68: фокус на окошко заказа по excelRow. Батч-68: без прыжков
    // в середину экрана — когда до края видимой области остаётся 5 строк,
    // таблица при каждом нажатии стрелки сдвигается ровно на одну строку;
    // первая/последняя строки достигаются только в начале/конце таблицы.
    // Б76: отметки шагов навигации: по ним отличаем одиночное нажатие
    // (всё сразу, как раньше) от быстрого потока зажатой стрелки.
    let lastKbdNavStepAt = 0;
    let kbdNavBurstSteps = 0;
    let deferredPitchTimer = 0;
    function noteKbdNavStep() {
      const nowMs = performance.now();
      kbdNavBurstSteps = nowMs - lastKbdNavStepAt < 180 ? kbdNavBurstSteps + 1 : 1;
      lastKbdNavStepAt = nowMs;
    }
    function focusQtyRow(rowNum){
      // Б76: калибровка шага и подгонка высоты окна — не на ходу в
      // быстром потоке шагов (высота окна «прыгала» посреди прокрутки),
      // а на паузе; одиночный переход — сразу, как раньше.
      if(performance.now()-lastKbdNavStepAt>350){ if(calibrateRowPitch())snapTableViewportToRows(); }
      else if(!deferredPitchTimer){ deferredPitchTimer=setTimeout(()=>{deferredPitchTimer=0;if(calibrateRowPitch())snapTableViewportToRows();},450); }
      const find=()=>el('tableBody').querySelector(`input[data-qty-row="${rowNum}"]`);
      const idx=filteredIndexOf(rowNum);
      const c=el('tableScrollContainer');
      const H=VIRTUAL_ROW_HEIGHT,margin=5*H;
      let inp=find();
      if(!inp&&idx>=0&&c){
        // Строки нет в отрисованном окне: один расчётный сдвиг по шагу
        // строки и одна отрисовка (дальше — только фактическая поправка).
        let base=0;
        const anyRow=el('tableBody').querySelector('tr[data-row]');
        if(anyRow){const ai=filteredIndexOf(Number(anyRow.dataset.row));if(ai>=0)base=anyRow.offsetTop-ai*H;}
        const rowTop=base+idx*H,rowBottom=rowTop+H;
        let st=c.scrollTop;
        if(rowBottom>st+c.clientHeight-margin)st=rowBottom-c.clientHeight+margin;
        else if(rowTop<st+margin)st=rowTop-margin;
        st=Math.max(0,Math.min(Math.round(st),Math.max(0,c.scrollHeight-c.clientHeight)));
        if(st!==c.scrollTop){c.scrollTop=st;renderTableBodyWindow(false);}
        inp=find();
      }
      // Б76: одна фактическая поправка по реальной геометрии строки.
      // Раньше перед ней шёл ещё и «расчётный» сдвиг от условной высоты —
      // пара микродвижений туда-обратно на каждом шаге и дёргала экран.
      // Сдвиг привязан к целым пикселям: строки не «плавают» на долях.
      if(inp&&c){
        const tr=inp.closest('tr[data-row]');
        const rr=tr?.getBoundingClientRect(),cr=c.getBoundingClientRect();
        if(rr&&rr.height>0&&cr.height>0){
          const rowTop=c.scrollTop+(rr.top-cr.top-(c.clientTop||0)),rowBottom=rowTop+rr.height;
          let st=c.scrollTop;
          if(rowBottom>st+c.clientHeight-margin)st=rowBottom-c.clientHeight+margin;
          else if(rowTop<st+margin)st=rowTop-margin;
          st=Math.max(0,Math.min(Math.round(st),Math.max(0,c.scrollHeight-c.clientHeight)));
          if(Math.abs(st-c.scrollTop)>0.5){c.scrollTop=st;renderTableBodyWindow(false);inp=find();}
        }
      }
      if(inp){try{inp.focus({preventScroll:true});}catch(_){inp.focus();}inp.select();}
    }
    el('tableBody').addEventListener('keydown', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      // Батч-66: стрелки вверх/вниз перемещаются по колонке «Заказ».
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step=e.key==='ArrowDown'?1:-1;
        noteKbdNavStep();
        // Б75: повторы клавиши при зажатой стрелке копятся и применяются
        // одним переходом за кадр — очередь событий не растёт и таблица
        // не «подвисает», догоняя прокрутку после отпускания клавиши.
        if(e.repeat){
          if(inp.dataset.dirty==='1')commitQtyOverride(inp);
          setKbdNav(true);
          queueKbdNavStep(inp,step);
          return;
        }
        const idx=filteredIndexOf(Number(inp.dataset.qtyRow));
        const target=state.filteredItems[idx+step];
        if(!target)return;
        if(inp.dataset.dirty==='1')commitQtyOverride(inp);
        setKbdNav(true);
        focusQtyRow(target.excelRow);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        clearTimeout(liveOverrideTimer);
        const rowNum = Number(inp.dataset.qtyRow);
        const prevQty = Number(inp.dataset.origQty ?? 0);
        state.pendingOverrides.delete(rowNum);
        inp.value = inp.dataset.origVal ?? (prevQty===0?'':fmtInt(prevQty));
        inp.dataset.freshEdit = '1';
        inp.dataset.dirty = '0';
        if(inp.value==='преброс')state.orderTransferRows.add(rowNum);else state.orderTransferRows.delete(rowNum);
        updateRowSumLive(rowNum, prevQty);
        inp.blur();
        return;
      }
      if (inp.dataset.freshEdit === '1' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (/^\d$/.test(e.key)) {
          inp.value = '';
          inp.dataset.freshEdit = '0';
          inp.dataset.dirty = '1';
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          inp.value = '';
          inp.dataset.freshEdit = '0';
          inp.dataset.dirty = '1';
          const rowNum = Number(inp.dataset.qtyRow);
          state.orderTransferRows.delete(rowNum);
          state.pendingOverrides.set(rowNum, 0);
          updateRowSumLive(rowNum, 0);
          clearTimeout(liveOverrideTimer);
          liveOverrideTimer = setTimeout(() => {
            pushOverrideToServer(rowNum, 0, true);
          }, 280);
        }
      }
    });

    el('tableBody').addEventListener('input', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      inp.dataset.freshEdit = '0';
      inp.dataset.dirty = '1';
      const digits = inp.value.replace(/[^\d]/g, '');
      const transfer=inp.value.includes('*') || inp.value.trim().toLowerCase()==='преброс';
      const row=Number(inp.dataset.qtyRow);
      if(transfer)state.orderTransferRows.add(row);else state.orderTransferRows.delete(row);
      const formatted = transfer?'преброс':digits === '' || Number(digits)===0 ? '' : Number(digits).toLocaleString('ru-RU');
      if (inp.value !== formatted) inp.value = formatted;
      const rowNum = Number(inp.dataset.qtyRow);
      const val = parseQtyInput(formatted);
      state.pendingOverrides.set(rowNum, val);
      updateRowSumLive(rowNum, val);
      clearTimeout(liveOverrideTimer);
      liveOverrideTimer = setTimeout(() => {
        pushOverrideToServer(rowNum, val, true, transfer);
      }, 280);
    });

    el('tableBody').addEventListener('change', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      if (inp.dataset.freshEdit === '1') return;
      commitQtyOverride(inp);
    });

    el('tableBody').addEventListener('focusout', (e) => {
      const inp = e.target.closest('input[data-qty-row]');
      if (!inp) return;
      commitQtyOverride(inp);
    });

    // Переход по клику на строку во вкладке неликвидов и подгрузка больших списков
    document.body.addEventListener('click', (e) => {
      const moreBtn = e.target.closest('[data-overstock-more]');
      if (moreBtn) {
        if (moreBtn.dataset.overstockMore === 'all') {
          state.overstockLimit = 0;
        } else {
          state.overstockLimit = (state.overstockLimit || 500) + Number(moreBtn.dataset.overstockMore || 500);
        }
        if (state.report) renderOverstockView(state.report);
        return;
      }

      const jumpRow = e.target.closest('tr[data-jump-row]');
      if (jumpRow) {
        if (state.justResizedColumn || e.target.closest('.col-resizer')) return;
        const rNum = Number(jumpRow.dataset.jumpRow);
        state.selectedExcelRow = rNum;
        clearAllMultiSelectFilters();
        if (el('inpSearch')) el('inpSearch').value = '';
        el('fltSupplier').value = '';
        if (state.report) populateFilterDropdowns(state.report);
        recomputeFilteredList();
        if (state.report) renderKPIs(state.report);
        document.querySelector('.tab-btn[data-tab="table"]').click();
        const targetIdx = state.filteredItems.findIndex((x) => x.excelRow === rNum);
        renderTable();
        requestAnimationFrame(() => {
          if (targetIdx >= 0 && state.filteredItems.length > VIRTUAL_THRESHOLD) {
            const tableEl = el('itemsTable');
            const tableTop = 0;
            const rowH = VIRTUAL_ROW_HEIGHT;
            const approxY = Math.max(0, tableTop + targetIdx * rowH - window.innerHeight * 0.35);
            el('tableScrollContainer').scrollTop = approxY;
            renderTableBodyWindow(true);
          }
          el('tableBody').querySelector(`tr[data-row="${rNum}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
    });

    el('suppliersBody').addEventListener('change', (e) => {
      // Батч-59: «Расширенный заказ» — птичка строки управляет форматом выгрузки её заказа.
      const ext = e.target.closest('input[data-ext-order]');
      if (ext) {
        if (ext.checked) state.extendedOrderSuppliers.add(ext.dataset.extOrder);
        else state.extendedOrderSuppliers.delete(ext.dataset.extOrder);
        state.hasUnsavedChanges = true;
        if (state.report) renderSuppliersView(state.report);
        return;
      }
      const chk = e.target.closest('input[data-sup-row-check]');
      if (!chk) return;
      const sup = normalizeSupName(chk.dataset.supRowCheck);
      if (chk.checked) {
        state.checkedSuppliers.add(sup);
      } else {
        state.checkedSuppliers.delete(sup);
      }
      refreshAfterSupplierCheckChange();
    });

    // Батч-60: предварительный просмотр — количество редактируется прямо в окне
    // (тот же api/override, что и ввод в основной таблице), по каждой строке
    // видна сумма (количество × цена); в файл заказа сумма не попадает.
    let orderPreviewCtx=null;
    function renderOrderPreview(){
      if(!orderPreviewCtx)return;
      const items=[...orderPreviewCtx.rows].map(r=>state.rowMap.get(r)).filter(Boolean);
      el('orderPreviewBody').innerHTML=items.map(it=>`<tr><td>${esc(it.sku)}</td><td>${esc(it.name)}</td><td>шт.</td><td>${fmtInt(it.sumSalesLast12M)}</td><td>${fmtStock(it.closingStock)}</td><td><input type="number" class="qty-input preview-qty-input" data-preview-qty-row="${it.excelRow}" min="0" step="1" value="${Number(it.finalOrderQty)>0?Number(it.finalOrderQty):''}" aria-label="Заказ: ${esc(it.name)}" /></td><td class="preview-row-sum">${fmtMoney(calcLineSum(it.finalOrderQty,it.purchasePrice))} руб.</td></tr>`).join('') || '<tr><td colspan="7">В заказе нет позиций</td></tr>';
      const totalQty=items.reduce((sum,it)=>sum+Number(it.finalOrderQty||0),0);
      const totalSum=items.reduce((sum,it)=>sum+calcLineSum(it.finalOrderQty,it.purchasePrice),0);
      el('orderPreviewTotal').textContent=`Позиций: ${items.length} • Заказ: ${fmtInt(totalQty)} шт. • Сумма: ${fmtMoney(totalSum)} руб.`;
    }
    el('suppliersBody').addEventListener('click', async (e) => {
      // Б70: столбец «Почта» — тот же заказ уходит письмом с подтверждением.
      const mailBtn = e.target.closest('[data-mail-sup]');
      if (mailBtn) { openMailSend(mailBtn.dataset.mailSup, mailBtn.dataset.mailWh || '', mailBtn.dataset.mailExt === '1'); return; }
      const clearOrderBtn = e.target.closest('[data-supplier-order-clear]');
      if (clearOrderBtn) {
        const supplier = normalizeSupName(clearOrderBtn.dataset.clearSup);
        const warehouse = clearOrderBtn.dataset.clearWh || '';
        const summary = (state.report?.suppliers || []).find(row => normalizeSupName(row.supplier) === supplier && (row.warehouse || '') === warehouse);
        const approved = await safetyDialog('Очистить заказ поставщика?',
          `Поставщик: ${supplier}\nСклад: ${warehouse || '(не указан)'}\nСумма заказа: ${fmtMoney(summary?.totalOrderCost || 0)} руб.\n\nБудут очищены количества только этого поставщика на этом складе. Другие склады, поставщики, галочки и эталон не изменятся.`);
        if (approved) await clearSupplierOrderOnWarehouse(supplier, warehouse, clearOrderBtn);
        return;
      }
      const btn = e.target.closest('[data-filter-sup]');
      if (!btn) return;
      const supplier=btn.dataset.filterSup,warehouse=btn.dataset.filterWh||'';
      const items=(state.report?.items||[]).filter(it=>normalizeSupName(it.supplier)===normalizeSupName(supplier) && (it.warehouse||'')===warehouse && Number(it.finalOrderQty)>0);
      orderPreviewCtx={supplier,warehouse,rows:new Set(items.map(it=>it.excelRow))};
      el('orderPreviewTitle').textContent=`Предварительный просмотр: ${supplier} • ${warehouse||'Склад не указан'}`;
      renderOrderPreview();
      const modal=el('orderPreviewModal');modal.classList.remove('hidden');modal._returnFocus=btn;el('btnCloseOrderPreview').focus();
    });
    // Батч-61: при наведении на окошко заказа и при получении фокуса текущее
    // значение выделяется целиком — ввод нового значения сразу заменяет его,
    // стирать вручную не нужно.
    const selectPreviewQty=inp=>{if(!inp)return;if(document.activeElement!==inp)inp.focus();try{inp.select();}catch(_){} inp.dataset.replaceOnType='1';};
    // У number-полей выделение текста доступно не везде, поэтому первый
    // введённый символ гарантированно очищает окошко перед вводом.
    el('orderPreviewBody').addEventListener('keydown', (e) => {
      const inp=e.target.closest('input[data-preview-qty-row]');
      if(!inp)return;
      // Батч-66: стрелки вверх/вниз ходят и по окошкам заказа предпросмотра.
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();
        const inputs=[...el('orderPreviewBody').querySelectorAll('input[data-preview-qty-row]')];
        const next=inputs[inputs.indexOf(inp)+(e.key==='ArrowDown'?1:-1)];
        if(next){next.focus();try{next.select();}catch(_){} next.dataset.replaceOnType='1';}
        return;
      }
      if(inp.dataset.replaceOnType==='1'&&e.key.length===1){inp.value='';inp.dataset.replaceOnType='';}
    });
    el('orderPreviewBody').addEventListener('mouseover', (e) => {
      const inp=e.target.closest('input[data-preview-qty-row]');
      if(inp)selectPreviewQty(inp);
    });
    el('orderPreviewBody').addEventListener('focusin', (e) => {
      const inp=e.target.closest('input[data-preview-qty-row]');
      if(inp)inp.select();
    });
    // Локальный пересчёт суммы строки и итога при вводе; сохранение — по change.
    el('orderPreviewBody').addEventListener('input', (e) => {
      const inp=e.target.closest('input[data-preview-qty-row]');
      if(!inp)return;
      const it=state.rowMap.get(Number(inp.dataset.previewQtyRow));
      const val=Math.max(0,Math.round(Number(inp.value)||0));
      const sumTd=inp.closest('tr')?.querySelector('.preview-row-sum');
      if(sumTd&&it)sumTd.textContent=`${fmtMoney(calcLineSum(val,it.purchasePrice))} руб.`;
      let totalQty=0,totalSum=0,count=0;
      el('orderPreviewBody').querySelectorAll('input[data-preview-qty-row]').forEach(other=>{
        const item=state.rowMap.get(Number(other.dataset.previewQtyRow));if(!item)return;
        const v=Math.max(0,Math.round(Number(other.value)||0));totalQty+=v;totalSum+=calcLineSum(v,item.purchasePrice);count++;
      });
      el('orderPreviewTotal').textContent=`Позиций: ${count} • Заказ: ${fmtInt(totalQty)} шт. • Сумма: ${fmtMoney(totalSum)} руб.`;
    });
    el('orderPreviewBody').addEventListener('change', async (e) => {
      const inp=e.target.closest('input[data-preview-qty-row]');
      if(!inp)return;
      const rowNum=Number(inp.dataset.previewQtyRow);
      const val=Math.max(0,Math.round(Number(inp.value)||0));
      inp.value=val>0?String(val):'';
      await pushOverrideToServer(rowNum,val);
      renderOrderPreview();
    });

    const closeOrderPreview=()=>{const modal=el('orderPreviewModal');modal.classList.add('hidden');modal._returnFocus?.focus();};
    el('btnCloseOrderPreview').addEventListener('click',closeOrderPreview);
    el('orderPreviewModal').addEventListener('click',e=>{if(e.target===el('orderPreviewModal'))closeOrderPreview();});
    el('orderPreviewModal').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeOrderPreview();}if(e.key==='Tab'){const focusables=[...el('orderPreviewModal').querySelectorAll('button,input')].filter(x=>!x.disabled);if(!focusables.length)return;const first=focusables[0],last=focusables[focusables.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});

    // «Загрузить новую ведомость» открывает выбор из трёх действий: ведомость,
    // эталон или отмена (возврат в основное меню без каких-либо проверок).
    el('btnUpload').addEventListener('click', () => {
      const modal=el('uploadChoiceModal');modal.classList.remove('hidden');modal._returnFocus=document.activeElement;el('btnPickWorkbookFile').focus();
    });
    const closeUploadChoice=()=>{const modal=el('uploadChoiceModal');modal.classList.add('hidden');modal._returnFocus?.focus();};
    el('btnCloseUploadChoice').addEventListener('click',closeUploadChoice);
    el('btnCancelUploadChoice').addEventListener('click',closeUploadChoice);
    el('uploadChoiceModal').addEventListener('click',e=>{if(e.target===el('uploadChoiceModal'))closeUploadChoice();});
    el('uploadChoiceModal').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeUploadChoice();}if(e.key==='Tab'){e.preventDefault();el('btnPickWorkbookFile').focus();}});
    el('btnPickWorkbookFile').addEventListener('click',()=>{closeUploadChoice();el('fileInput').click();});
    el('btnPickEtalonFile').addEventListener('click',()=>{closeUploadChoice();el('etalonFileInput').click();});
    el('fileInput').addEventListener('change', (e) => {
      uploadExcelFile(e.target.files?.[0]);
      e.target.value = '';
    });

    el('btnLoadSavedDb').addEventListener('click', () => openSavedDbModal());
    el('btnCloseSavedDbModal').addEventListener('click', () => closeSavedDbModal());
    el('btnPickSavedDbFile').addEventListener('click', () => el('savedDbFileInput').click());
    el('savedDbFileInput').addEventListener('change', (e) => {
      uploadSavedDatabaseFile(e.target.files?.[0]);
      e.target.value = '';
    });
    el('savedDbModal').addEventListener('click', (e) => {
      if (e.target === el('savedDbModal')) closeSavedDbModal();
    });
    el('savedDbList').addEventListener('click', (e) => {
      const dlLink = e.target.closest('[data-dl-saved]');
      if (dlLink) {
        isDownloadingFile = true;
        setTimeout(() => { isDownloadingFile = false; }, 1500);
        return;
      }
      const loadBtn = e.target.closest('[data-load-saved]');
      if (loadBtn) {
        loadSavedDatabaseByName(loadBtn.dataset.loadSaved);
      }
    });


    // Обработка отметок галочкой в столбце «+»
    el('tableBody').addEventListener('change', (e) => {
      const plusChk = e.target.closest('input[data-plus-row]');
      if (!plusChk) return;
      const rowNum = Number(plusChk.dataset.plusRow);
      const markedItem = state.rowMap.get(rowNum);
      if (markedItem) {
        const markKey = propertyKey(markedItem);
        if (plusChk.checked) markStocks[markKey] = Number(markedItem.closingStock) || 0;
        else delete markStocks[markKey];
      }
      if (plusChk.checked) {
        plusChk.classList.add('has-plus');
        state.staryoRows.add(rowNum);
      } else {
        plusChk.classList.remove('has-plus');
        state.staryoRows.delete(rowNum);
      }
      keepPropertyRowsStable(() => {
        rememberNomenclatureProperties([state.rowMap.get(rowNum)]);
        recomputeReportSummaries(state.report);
        renderKPIs(state.report);
        syncProperties().catch(err => showToast(err.message));
        if (state.report) populateFilterDropdowns(state.report);
        if (state.comparison || state.unmarkedOnly || state.msFilters.plus.size === 1 || Object.hasOwn(state.colFilters, 'plus')) {
          keepPropertyRowsStable(recomputeFilteredList);
          if (state.report) renderKPIs(state.report);
        }
        renderTable();
      });
    });

    el('btnSaveInPlace').addEventListener('click', async () => {
      if (state.checkedSuppliers.size === 0) {
        showToast('Отметьте галочками поставщиков в списке «Все поставщики»');
        return;
      }
      try {
        await syncSelectedSuppliersToServer();
        const res = await apiPost('api/save-inplace', {});
        showToast(`Сохранено в «${res.filePath}» (${res.items} поз., ${res.units} ед. в столбце 8)`);
      } catch (err) {
        showToast(err.message);
      }
    });

    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      el('dropOverlay').classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) el('dropOverlay').classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      el('dropOverlay').classList.add('hidden');
      const f = e.dataTransfer?.files?.[0];
      if (f) uploadExcelFile(f);
    });

    el('btnFullscreen')?.addEventListener('click', async () => {
      const isAppFullWindow = Math.abs(window.outerWidth - screen.width) <= 2 && Math.abs(window.outerHeight - screen.height) <= 2;
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      } else if (isAppFullWindow && state.desktopMode) {
        const targetW = Math.round(screen.availWidth * 0.92);
        const targetH = Math.round(screen.availHeight * 0.9);
        window.resizeTo(targetW, targetH);
        window.moveTo(
          Math.max(0, Math.round((screen.availWidth - targetW) / 2)),
          Math.max(0, Math.round((screen.availHeight - targetH) / 2)),
        );
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {
          window.moveTo(0, 0);
          window.resizeTo(screen.availWidth, screen.availHeight);
        });
      }
    });

    // Б77: кнопка «Выход» открывает вопрос «Сохранить эталон?» —
    // раньше диалог существовал, но его ничего не открывало.
    el('btnAppExit')?.addEventListener('click', () => openCloseConfirmModal());
    el('btnCloseSaveCancel').addEventListener('click', () => {
      closeCloseConfirmModal();
    });
    el('closeConfirmModal').addEventListener('click', (e) => {
      if (e.target === el('closeConfirmModal')) closeCloseConfirmModal();
    });
    el('btnCloseSaveYes').addEventListener('click', async () => {
      const yesBtn = el('btnCloseSaveYes');
      const noBtn = el('btnCloseSaveNo');
      if (yesBtn) yesBtn.disabled = true;
      if (noBtn) noBtn.disabled = true;
      if (!(await saveProperties(false))) {
        if (yesBtn) yesBtn.disabled = false;
        if (noBtn) noBtn.disabled = false;
        return;
      }
      if (state.report) {
        const ok = await saveDatabase('close');
        if (!ok) {
          if (yesBtn) yesBtn.disabled = false;
          if (noBtn) noBtn.disabled = false;
          return;
        }
        // Б70: при выходе спрашиваем «Сохранить эталон?» — эталон пишется
        // только вручную, этим явным подтверждением.
        let etalonSaved = false;
        try { etalonSaved = await saveEtalonWithConfirm(state.clientEpoch); }
        catch (err) { showToast(`Ошибка сохранения эталона: ${err.message}`); }
        if (!etalonSaved) {
          if (yesBtn) yesBtn.disabled = false;
          if (noBtn) noBtn.disabled = false;
          return;
        }
      }
      await performFinalAppClose();
    });
    el('btnCloseSaveNo').addEventListener('click', async () => {
      const yesBtn = el('btnCloseSaveYes');
      const noBtn = el('btnCloseSaveNo');
      if (yesBtn) yesBtn.disabled = true;
      if (noBtn) noBtn.disabled = true;
      const stay = () => {
        if (yesBtn) yesBtn.disabled = false;
        if (noBtn) noBtn.disabled = false;
      };
      // Б77: «Не сохранять» относится только к эталону — ведомость при
      // выходе сохраняется автоматически в любом случае.
      if (!(await saveProperties(false))) { stay(); return; }
      if (state.report) {
        const ok = await saveDatabase('close');
        if (!ok) { stay(); return; }
      }
      await performFinalAppClose();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!el('adminNoticeModal').classList.contains('hidden')) {
          closeAdminNotice();
        } else if (!el('closeConfirmModal')?.classList.contains('hidden')) {
          closeCloseConfirmModal();
        } else if (!el('savedDbModal')?.classList.contains('hidden')) {
          closeSavedDbModal();
        }
      }
    });

    // Автоматическое автосохранение каждые 3 минуты поверх ранее сохранённых файлов
    setInterval(() => {
      if (state.report && !isClearingDatabase && !state.isSavingDb) {
        saveDatabase('autosave');
      }
    }, AUTOSAVE_INTERVAL_MS);

    window.addEventListener('pagehide', () => {
      if (!isClosingConfirmed && navigator.sendBeacon) {
        const changes = {};
        for (const [key,value] of Object.entries(nomenclatureProperties)) {
          if (acknowledgedProperties[key] !== value) changes[key] = value;
        }
        // Keep the last-chance request small: browsers limit keepalive/beacon bodies.
        navigator.sendBeacon('api/properties', new Blob([JSON.stringify({properties:changes,markStocks:{...markStocks},save:true,removeKeys:[...retiredGlobalPropertyKeys]})], {type:'application/json'}));
      }
    });

    window.addEventListener('beforeunload', (e) => {
      if (isClosingConfirmed || isDownloadingFile) return;
      if (state.report || propertiesDirty || state.hasUnsavedChanges) {
        // Б78: только системный вопрос браузера, без нашего диалога
        // «вслепую»: «Отмена» = просто продолжить работу, а вопрос
        // «Сохранить эталон?» задаёт кнопка «Выход» до закрытия.
        // Ведомость при закрытии сохранит сервер (автосейв при завершении).
        e.preventDefault();
        e.returnValue = '';
      }
    });

    document.addEventListener('click', (e) => {
      const exportLink = e.target.closest('a[href*="api/export/"], a[href*="api/db/download"]');
      if (exportLink) {
        isDownloadingFile = true;
        setTimeout(() => { isDownloadingFile = false; }, 1500);
        return;
      }
      if (state.report && e.target.closest('.tab-btn, .preset-chip, #btnSales12, #btnRelevant, #btnCheckAllSuppliers, #btnUncheckAllSuppliers, [data-ms-all], [data-ms-none], #btnSearchCheckAll, #btnSearchUncheckAll')) {
        state.hasUnsavedChanges = true;
      }
    });
    document.addEventListener('change', (e) => {
      if (state.report && e.target.closest('main.workspace, #supplierDropdownMenu')) {
        state.hasUnsavedChanges = true;
      }
    });
    document.addEventListener('input', (e) => {
      if (state.report && e.target.closest('main.workspace, #supplierDropdownMenu')) {
        state.hasUnsavedChanges = true;
      }
    });

    const syncStickyHeaderOffset = () => {
      document.documentElement.style.setProperty('--sticky-head-top', '0px');
      document.documentElement.style.setProperty('--sticky-toolbar-top', '0px');
    };
    syncStickyHeaderOffset();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncStickyHeaderOffset);
      ro.observe(el('appHeaderShell'));
      ro.observe(el('overstockToolbar'));
    }
    bindExcelFilters();

    const heartbeat = () => {
      fetch('api/heartbeat', { method: 'POST', keepalive: true }).catch(() => {});
    };
    heartbeat();
    setInterval(heartbeat, 3000);
    window.addEventListener('pageshow', heartbeat);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) heartbeat(); });
    // Reload/navigation is a detach hint, never an immediate shutdown. A fresh
    // heartbeat cancels it; BFCache pages remain resumable without a detach hint.
    window.addEventListener('pagehide', event => {
      if (state.desktopMode && !isClosingConfirmed && !event.persisted && navigator.sendBeacon) {
        navigator.sendBeacon('api/client-detach', '{}');
      }
    });

  }

  function initColumnResizers(root = document) {
    if (root === document) {
      try {
        localStorage.removeItem('ostatki_v4_col_widths');
      } catch (_) {}
    }

    root.querySelectorAll('table.data-table').forEach((table) => {
      const headRow = table.querySelector('thead tr');
      if (!headRow) return;
      const ths = [...headRow.querySelectorAll('th')];
      if (ths.length === 0) return;

      const resetTableDefaultWidths = () => {
        table.classList.remove('table-manual-cols');
        table.style.width = '';
        table.querySelector('colgroup')?.remove();
        ths.forEach((h) => { h.style.width = ''; });
        if (table.id === 'overstockTable') {
          state.ovColWidths = null;
        }
      };

      ths.forEach((th) => {
        if (th.querySelector('.col-resizer')) return;
        const handle = document.createElement('span');
        handle.className = 'col-resizer';
        handle.title = 'Потяните границу для настройки ширины столбца (двойной клик — ширина по умолчанию)';
        th.appendChild(handle);

        handle.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        handle.addEventListener('dblclick', (e) => {
          e.preventDefault();
          e.stopPropagation();
          resetTableDefaultWidths();
          showToast('Восстановлена ширина столбцов по умолчанию');
        });

        handle.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();

          const visibleThs = ths.filter((h) => h.offsetParent !== null);
          const visIdx = visibleThs.indexOf(th);
          if (visIdx < 0) return;

          const initialWidths = visibleThs.map((h) => Math.max(24, Math.round(h.getBoundingClientRect().width)));
          let colgroup = table.querySelector('colgroup');
          if (!colgroup || colgroup.children.length !== visibleThs.length) {
            colgroup?.remove();
            colgroup = document.createElement('colgroup');
            for (let i = 0; i < visibleThs.length; i++) {
              colgroup.appendChild(document.createElement('col'));
            }
            table.insertBefore(colgroup, table.firstChild);
          }
          const cols = [...colgroup.querySelectorAll('col')];
          table.classList.add('table-manual-cols');
          initialWidths.forEach((w, idx) => {
            cols[idx].style.width = `${w}px`;
            visibleThs[idx].style.width = `${w}px`;
          });
          fitTableToViewport(table);

          const startX = e.clientX;
          const startWidth = initialWidths[visIdx];
          const currentWidths = [...initialWidths];
          if (table.id === 'overstockTable') {
            state.ovColWidths = [...currentWidths];
          }

          handle.classList.add('resizing');
          document.body.classList.add('col-resize-active');

          const onMouseMove = (moveEv) => {
            const delta = moveEv.clientX - startX;
            const adjacent = visIdx < visibleThs.length - 1 ? visIdx + 1 : visIdx - 1;
            if (adjacent < 0) return;
            const minWidth = Math.min(24, initialWidths[visIdx], initialWidths[adjacent]);
            const change = Math.max(minWidth - startWidth, Math.min(delta, initialWidths[adjacent] - minWidth));
            currentWidths[visIdx] = startWidth + change;
            currentWidths[adjacent] = initialWidths[adjacent] - change;
            currentWidths.forEach((width, idx) => { cols[idx].style.width = `${width}px`; });
            fitTableToViewport(table);
            if (table.id === 'overstockTable') {
              state.ovColWidths = [...currentWidths];
            }
          };

          const onMouseUp = () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            handle.classList.remove('resizing');
            document.body.classList.remove('col-resize-active');
            state.justResizedColumn = true;
            setTimeout(() => { state.justResizedColumn = false; }, 180);
          };

          window.addEventListener('mousemove', onMouseMove);
          window.addEventListener('mouseup', onMouseUp);
        });
      });
    });
  }

  // Б75: суммы поставщиков считаются одним проходом по позициям и
  // кэшируются по объекту отчёта. Раньше сумма пересчитывалась полным
  // проходом на каждое нажатие стрелки (renderCurrentSupplier по фокусу) —
  // при ~33 тыс. позиций быстрая прокрутка стрелками подвисала.
  let supplierSumsCache = null;
  let supplierSumsCacheReport = null;
  let supplierSumsDirty = true;
  function supplierOrderSum(supplier) {
    if (!state.report) return 0;
    if (supplierSumsDirty || supplierSumsCacheReport !== state.report || !supplierSumsCache) {
      supplierSumsCache = new Map();
      supplierSumsCacheReport = state.report;
      for (const it of state.report.items || []) {
        if (!warehouseIsActive(it.warehouse)) continue;
        const key = normalizeSupName(it.supplier);
        supplierSumsCache.set(key, (supplierSumsCache.get(key) || 0) + calcLineSum(it.finalOrderQty, it.purchasePrice));
      }
      supplierSumsDirty = false;
    }
    return Math.round((supplierSumsCache.get(supplier) || 0) * 100) / 100;
  }
  function renderCurrentSupplier() {
    const filtered = state.colFilters.supplier;
    const nameEl = el('currentSupplierName');
    // Несколько выбранных поставщиков: бейдж не должен приписывать их заказ
    // поставщику из последней выделенной строки — показываем количество
    // и суммарный заказ всех выбранных (совпадает с бюджетом закупки).
    if (filtered?.length > 1) {
      let total = 0;
      for (const s of filtered) total += supplierOrderSum(s);
      nameEl.textContent = `Выбрано поставщиков: ${filtered.length}`;
      nameEl.title = filtered.join(', ');
      el('currentSupplierSum').textContent = `${fmtMoney(Math.round(total * 100) / 100)} руб.`;
      return;
    }
    const row = state.rowMap.get(state.selectedExcelRow);
    const supplier = filtered?.length === 1 ? filtered[0] : (el('fltSupplier')?.value || (row ? normalizeSupName(row.supplier) : ''));
    nameEl.textContent = supplier || 'Поставщик не выбран';
    nameEl.title = supplier;
    el('currentSupplierSum').textContent = `${fmtMoney(supplier ? supplierOrderSum(supplier) : 0)} руб.`;
  }
  function refreshSupplierSelection() {
    state.hasUnsavedChanges = true;
    syncSelectedSuppliersToServer();
    if(state.report) {renderKPIs(state.report);renderSuppliersView(state.report);populateFilterDropdowns(state.report);}
  }

  // Reserve space even when an auto-hidden Windows taskbar overlays the viewport.
  const floatingMenuAnchors = new Map();
  function fitFloatingMenu(pop,anchor) {
    if(!pop || !anchor || pop.classList.contains('hidden'))return;
    floatingMenuAnchors.set(pop,anchor);
    const viewport=window.visualViewport;
    const topEdge=(viewport?.offsetTop||0)+8;
    const bottomEdge=(viewport?.offsetTop||0)+(viewport?.height||window.innerHeight)-64;
    const leftEdge=(viewport?.offsetLeft||0)+8;
    const rightEdge=(viewport?.offsetLeft||0)+(viewport?.width||window.innerWidth)-8;
    pop.style.position='fixed';pop.style.right='auto';
    pop.style.maxHeight=`${Math.max(1,bottomEdge-topEdge)}px`;
    pop.style.maxWidth=`${Math.max(1,rightEdge-leftEdge)}px`;
    const r=anchor.getBoundingClientRect();
    const height=pop.getBoundingClientRect().height||pop.offsetHeight;
    const width=pop.getBoundingClientRect().width||pop.offsetWidth;
    pop.style.left=`${Math.max(leftEdge,Math.min(r.right-width,rightEdge-width))}px`;
    pop.style.top=`${Math.max(topEdge,Math.min(r.bottom+5,bottomEdge-height))}px`;
  }
  function repositionFloatingMenus(){
    for(const [pop,anchor] of floatingMenuAnchors)fitFloatingMenu(pop,anchor);
  }
  let excelMenu = null;
  const filterIcon = '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><path d="M1 2h14L10 8v5l-4 2V8z"/></svg>';
  const caretIcon = '<svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M3 6h10l-5 5z"/></svg>';
  function excelValue(it, key) {
    if(key==='finalOrderQty' && state.orderTransferRows.has(it.excelRow))return 'преброс';
    if(key==='finalOrderQty' && !Number(it.finalOrderQty) && state.highlightedOrderRows.has(it.excelRow))return 'Рекомендовано';
    if (key === 'plus') return state.staryoRows.has(it.excelRow) ? '✓' : '';
    if (key === 'unit') return 'шт.';
    if (key === 'supplier') return normalizeSupName(it.supplier);
    return String(it[key] ?? '');
  }
  // In comparison mode the «Номенклатура» column filter holds comparison properties.
  const COMPARISON_PROPERTY_LABELS = ['Новый товар', 'Остаток вырос', 'Рейтинг снизился'];
  function comparisonHasProperty(it, label) {
    const row = state.comparison?.get(it.excelRow);
    if (!row) return false;
    if (label === 'Новый товар') return Boolean(row.isNew);
    if (label === 'Остаток вырос') return Boolean(row.stockIncreased && row.etalonChecked);
    if (label === 'Рейтинг снизился') return Boolean(row.ratingDropped);
    return false;
  }
  const excelFilterMembershipCache = new Map();
  function excelFilterSet(key, values) {
    const cached = excelFilterMembershipCache.get(key);
    if (cached?.source === values) return cached.set;
    const set = new Set(values);
    excelFilterMembershipCache.set(key, { source: values, set });
    return set;
  }
  function matchesExcelFilters(it, except = '') {
    for (const key of Object.keys(state.colFilters)) {
      if (key === except) continue;
      const values = state.colFilters[key];
      if (key === 'name' && state.comparison) {
        if (!values.some(value => comparisonHasProperty(it, value))) return false;
      } else if (!excelFilterSet(key, values).has(excelValue(it, key))) {
        return false;
      }
    }
    return true;
  }
  function syncExcelHeaders() {
    document.querySelectorAll('[data-filter-col]').forEach(btn => {
      const key = btn.dataset.filterCol;
      const active = Object.hasOwn(state.colFilters, key);
      btn.innerHTML = active ? filterIcon : caretIcon;
      btn.setAttribute('aria-expanded', String(excelMenu?.key === key));
      btn.closest('th').classList.toggle('is-col-filtered', active);
      btn.closest('th').classList.toggle('is-col-open', excelMenu?.key === key);
      const sortKey = btn.closest('th').dataset.sort;
      btn.closest('th').setAttribute('aria-sort', state.sortKey === sortKey ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
    el('btnClearAllExcelFilters').classList.toggle('hidden', !hasActiveTableFilter());
  }
  function closeExcelFilter() {
    const anchor = excelMenu?.anchor;
    excelMenu = null;
    el('excelFilterPopover').classList.add('hidden');
    syncExcelHeaders();
    anchor?.focus({preventScroll:true});
  }
  function captureTableAnchor(){
    const scroll=el('tableScrollContainer').scrollTop,index=Math.min(state.filteredItems.length-1,Math.floor(scroll/VIRTUAL_ROW_HEIGHT));
    return {row:state.filteredItems[index]?.excelRow,index:Math.max(0,index),offset:scroll%VIRTUAL_ROW_HEIGHT};
  }
  function restoreTableAnchor(anchor){
    if(!anchor)return;
    const container=el('tableScrollContainer');
    const index=anchor.row==null?-1:state.filteredItems.findIndex(it=>it.excelRow===anchor.row);
    const targetIndex=Math.min(Math.max(0,index<0?anchor.index:index),Math.max(0,state.filteredItems.length-1));
    container.scrollTop=targetIndex*VIRTUAL_ROW_HEIGHT+anchor.offset;
    if(state.filteredItems.length>VIRTUAL_THRESHOLD)renderTableBodyWindow(true);
    syncTableOrderScrollbar();
  }
  function refreshExcelTable(anchor=null, options={}) {
    const {refreshKpis=true, refreshFilterDropdowns=true, refreshOrderButtons=!refreshKpis} = options;
    state.hasUnsavedChanges = true;
    if (orderHintRow !== null) hideOrderHint();
    recomputeFilteredList();
    if (state.report) {
      if (refreshKpis) renderKPIs(state.report);
      else if (refreshOrderButtons) {
        renderCurrentSupplier();
        renderOrderActionButtons();
      }
      if (refreshFilterDropdowns) populateFilterDropdowns(state.report);
    }
    renderTable();
    // Сохраняем строку на экране, а если фильтр её удалил — тот же индекс
    // и вертикальный сдвиг, ограниченные новой длиной списка.
    restoreTableAnchor(anchor);
  }
  function excelMatches() {
    const q = el('efSearchInput').value.trim().toLocaleLowerCase('ru');
    const matches = excelMenu.options.filter(o => o.label.toLocaleLowerCase('ru').includes(q));
    if (excelMenu.key === 'supplier' && excelMenu.sumSort) {
      // Один проход по ведомости: агрегируем все строки каждого поставщика.
      const sums = new Map();
      for (const it of state.report?.items || []) {
        const supplier = normalizeSupName(it.supplier);
        sums.set(supplier, (sums.get(supplier) || 0) + calcLineSum(it.finalOrderQty, it.purchasePrice));
      }
      const direction = excelMenu.sumSort === 'asc' ? 1 : -1;
      matches.sort((a, b) => direction * (Math.round((sums.get(a.value) || 0) * 100) - Math.round((sums.get(b.value) || 0) * 100)) || ruCollator.compare(a.label, b.label));
    }
    return matches;
  }
  function renderExcelOptions() {
    if (!excelMenu) return;
    const matches = excelMatches();
    const supplierMode = excelMenu.key === 'supplier';
    const selected = matches.filter(o => excelMenu.draft.has(o.value)).length;
    el('efSelectAllChk').checked = matches.length > 0 && selected === matches.length;
    el('efSelectAllChk').indeterminate = selected > 0 && selected < matches.length;
    el('efSelectAllLabel').textContent = el('efSearchInput').value ? '(Выделить найденные)' : '(Выделить все)';
    const rows = matches.slice(0, excelMenu.limit);
    el('efOptionsList').innerHTML = supplierMode ? rows.map(o => `<div class="ef-opt-row"><input type="checkbox" class="supplier-dd-check" data-excel-value="${esc(o.value)}" ${excelMenu.draft.has(o.value) ? 'checked' : ''} aria-label="Показать в таблице: ${esc(o.label)}" title="Показать поставщика в таблице"><button type="button" class="ef-supplier-name" data-supplier-current="${esc(o.value)}" title="Показать только этого поставщика">${esc(o.label)}</button><span class="ef-supplier-sum">${fmtMoney(supplierOrderSum(o.value))} р.</span><button type="button" class="btn btn-beige btn-sm ef-supplier-clear" data-supplier-clear="${esc(o.value)}" aria-label="Очистить заказ: ${esc(o.label)}">Очистить</button></div>`).join('') : rows.map(o => `<div class="ef-opt-row"><label class="ms-dd-option-label" title="${esc(o.label)}"><input class="supplier-dd-check" type="checkbox" data-excel-value="${esc(o.value)}" ${excelMenu.draft.has(o.value) ? 'checked' : ''}><span class="ms-dd-option-text">${esc(o.label)}</span></label><span class="ef-opt-count">${o.count}</span><button type="button" class="ef-opt-only-btn" data-excel-only="${esc(o.value)}">Только</button></div>`).join('') || '<p class="muted" style="padding:12px">Ничего не найдено</p>';
    if (matches.length > rows.length) el('efOptionsList').insertAdjacentHTML('beforeend', '<button type="button" class="btn btn-secondary btn-sm" id="efMore">Показать ещё</button>');
    el('efCountInfo').textContent = `Выбрано: ${selected} из ${matches.length}`;
  }
  function openExcelFilter(anchor) {
    if (!state.report) return;
    const key = anchor.dataset.filterCol;
    if (excelMenu?.key === key) { closeExcelFilter(); return; }
    let options;
    if (state.comparison && key === 'name') {
      const counts = new Map(COMPARISON_PROPERTY_LABELS.map(label => [label, 0]));
      for (const it of state.report.items) {
        const row = state.comparison.get(it.excelRow);
        if (!row || !row.matches || !matchesExcelFilters(it, 'name')) continue;
        for (const label of COMPARISON_PROPERTY_LABELS) if (comparisonHasProperty(it, label)) counts.set(label, counts.get(label) + 1);
      }
      options = COMPARISON_PROPERTY_LABELS.map(label => ({value:label, count:counts.get(label), label}));
    } else {
      const counts = new Map();
      for (const it of state.report.items) {
        if (state.comparison) {
          const row = state.comparison.get(it.excelRow);
          if (!row || !row.matches || !matchesExcelFilters(it, key)) continue;
          // Column values follow the displayed comparison overlay, not the raw row.
          const value = excelValue({...it, salesSegment: row.currentRating}, key);
          counts.set(value, (counts.get(value) || 0) + 1);
          continue;
        } else {
          if (state.sales12Only && !(Number(it.sumSalesLast12M) > 0)) continue;
          if (state.unmarkedOnly && state.staryoRows.has(it.excelRow)) continue;
          if (!matchesExcelFilters(it, key)) continue;
        }
        const value = excelValue(it, key);
        counts.set(value, (counts.get(value) || 0) + 1);
      }
      options = [...counts].map(([value,count]) => ({value,count,label:value || '(Пустые)'})).sort((a,b) => ruCollator.compare(a.value,b.value));
    }
    const current = state.colFilters[key];
    excelMenu = {key, anchor, options, limit:500, draft:new Set(current ?? (key === 'supplier' && el('fltSupplier').value ? [el('fltSupplier').value] : options.map(o => o.value)))};
    const title = anchor.closest('th').querySelector('.th-excel-title').textContent;
    el('efTitleText').textContent = title;
    el('efBtnOk').textContent = 'ОК';
    el('efBtnCancel').classList.remove('hidden');
    el('efClearColLabel').textContent = `Удалить фильтр с «${title}»`;
    el('efClearCol').disabled = !current && !(key === 'supplier' && el('fltSupplier').value);
    const numeric = typeof state.report.items[0]?.[key] === 'number';
    el('efSortAscLabel').textContent = numeric ? 'Сортировка по возрастанию' : 'Сортировка от А до Я';
    el('efSortDescLabel').textContent = numeric ? 'Сортировка по убыванию' : 'Сортировка от Я до А';
    el('efSearchInput').value = '';
    el('efAddToFilterWrap').classList.add('hidden');
    const context = el('efContextBar');
    context.classList.toggle('hidden', key !== 'supplier' && key !== 'plus');
    context.innerHTML = key === 'supplier'
      ? '<span class="ef-supplier-help">Слева — показ в таблице · Справа — очистка заказа поставщика</span><button type="button" class="ef-quick-chip" data-supplier-sum-sort="desc" aria-pressed="false">Сумма заказа ↓</button><button type="button" class="ef-quick-chip" data-supplier-sum-sort="asc" aria-pressed="false">Сумма заказа ↑</button>'
      : key === 'plus' ? '<button type="button" class="ef-menu-cmd" id="efFillAllPlus">Заполнить всё</button><button type="button" class="ef-menu-cmd" id="efClearAllPlus">Отменить</button>' : '';
    const pop = el('excelFilterPopover');
    pop.classList.toggle('ef-wide', key === 'name' || key === 'supplier');
    pop.classList.remove('hidden');
    renderExcelOptions();
    fitFloatingMenu(pop,anchor);
    syncExcelHeaders();
    el('efSearchInput').focus();
  }
  function bindExcelFilters() {
    document.querySelectorAll('[data-filter-col]').forEach(btn => btn.addEventListener('click', e => {e.stopPropagation();openExcelFilter(btn);}));
    el('efContextBar').addEventListener('click', e => {
      if (e.target.closest('#efFillAllPlus, #efClearAllPlus') && excelMenu?.key === 'plus') {
        // Берём всю текущую выборку, а не только отрисованные виртуальные строки.
        const clear = Boolean(e.target.closest('#efClearAllPlus'));
        if (clear) {
          excelMenu.clearClicks = (excelMenu.clearClicks || 0) + 1;
          if (excelMenu.clearClicks < 4) return;
          excelMenu.clearClicks = 0;
        }
        for (const it of state.filteredItems) {
          if (clear) state.staryoRows.delete(it.excelRow);
          else state.staryoRows.add(it.excelRow);
        }
        rememberNomenclatureProperties(state.filteredItems);
        syncProperties().catch(err => showToast(err.message));
        closeExcelFilter();
        keepPropertyRowsStable(refreshExcelTable);
        return;
      }

      const button = e.target.closest('[data-supplier-sum-sort]');
      if (!button || excelMenu?.key !== 'supplier') return;
      excelMenu.sumSort = button.dataset.supplierSumSort;
      excelMenu.limit = 500;
      el('efContextBar').querySelectorAll('[data-supplier-sum-sort]').forEach(btn => {
        const active = btn === button;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      renderExcelOptions();
    });
    ['efCloseBtn','efBtnCancel'].forEach(id => el(id).addEventListener('click',closeExcelFilter));
    el('efSearchInput').addEventListener('input', () => {
      excelMenu.limit = 500;
      renderExcelOptions();
    });
    el('efSelectAllChk').addEventListener('change', e => {
      for (const o of excelMatches()) { if(e.target.checked) excelMenu.draft.add(o.value); else excelMenu.draft.delete(o.value); }
      renderExcelOptions();
    });
    el('efOptionsList').addEventListener('change', e => {
      if (!e.target.matches('[data-excel-value]')) return;
      if(e.target.checked) excelMenu.draft.add(e.target.dataset.excelValue); else excelMenu.draft.delete(e.target.dataset.excelValue);
      renderExcelOptions();
    });
    el('efOptionsList').addEventListener('click', async e => {
      const clear=e.target.closest('[data-supplier-clear]');
      if(clear){
        const supplier=clear.dataset.supplierClear,epoch=state.clientEpoch;
        try{
          const supplierRows=(state.report?.suppliers||[]).filter(row=>normalizeSupName(row.supplier)===supplier).sort((a,b)=>ruCollator.compare(a.warehouse||'',b.warehouse||''));
          const whLabel=wh=>wh?(wh.startsWith('Склад')?wh:`Склад ${wh}`):'(Склад не указан)';
          const choice=await safetyDialog('Очистить заказ поставщика?',`Поставщик: ${supplier}\nНажмите кнопку склада. Будет очищен заказ только на выбранном складе, включая ручные количества и «пер». Другие склады, поставщики, галочки и эталон не изменятся.`,'',null,{choices:supplierRows.map((row,index)=>({label:`${whLabel(row.warehouse||'')} + ${fmtMoney(row.totalOrderCost||0)} руб.`,value:index}))});
          if(typeof choice!=='number')return;
          const warehouse=supplierRows[choice]?.warehouse||'';
          if(epoch!==state.clientEpoch)return;
          await clearSupplierOrderOnWarehouse(supplier,warehouse,clear,epoch);
        }catch(err){showToast(err.message);}finally{clear.disabled=false;}
        return;
      }

      if(e.target.hasAttribute('data-supplier-current')) {
        state.colFilters.supplier = [e.target.dataset.supplierCurrent];
        el('fltSupplier').value = '';
        closeExcelFilter(); refreshExcelTable(null,{refreshKpis:false,refreshFilterDropdowns:false,refreshOrderButtons:true}); return;
      }
      if(e.target.id === 'efMore') {excelMenu.limit += 500;renderExcelOptions();}
      if(e.target.hasAttribute('data-excel-only')) {excelMenu.draft = new Set([e.target.dataset.excelOnly]);el('efBtnOk').click();}
    });
    el('efBtnOk').addEventListener('click', () => {
      if(!excelMenu) return;
      const {key,draft,options} = excelMenu;
      if(key === 'supplier') el('fltSupplier').value = '';
      const q = el('efSearchInput').value.trim();
      const values = q ? excelMatches().filter(o => draft.has(o.value)).map(o => o.value) : [...draft];
      if(key!=='supplier' && !q && options.every(o => draft.has(o.value)) && draft.size === options.length) delete state.colFilters[key];
      else state.colFilters[key] = values;
      const filterAffectsWarehouse = key === 'warehouse';
      const filterAffectsSupplier = key === 'supplier';
      closeExcelFilter();
      refreshExcelTable(null,{
        refreshKpis:filterAffectsWarehouse,
        refreshFilterDropdowns:filterAffectsWarehouse,
        refreshOrderButtons:filterAffectsSupplier,
      });
    });
    el('efClearCol').addEventListener('click', () => {
      const key=excelMenu.key;
      if(key === 'supplier') el('fltSupplier').value = '';
      delete state.colFilters[key];
      closeExcelFilter();
      const filterAffectsWarehouse=key==='warehouse';
      refreshExcelTable(null,{refreshKpis:filterAffectsWarehouse,refreshFilterDropdowns:filterAffectsWarehouse,refreshOrderButtons:key==='supplier'});
    });
    for(const [id,dir] of [['efSortAsc','asc'],['efSortDesc','desc']]) el(id).addEventListener('click', () => {
      state.sortKey = excelMenu.anchor.closest('th').dataset.sort;state.sortDir=dir;closeExcelFilter();refreshExcelTable(null,{refreshKpis:false,refreshFilterDropdowns:false,refreshOrderButtons:false});
    });
    el('btnClearAllExcelFilters').addEventListener('click', () => {
      clearAllMultiSelectFilters();if (el('inpSearch')) el('inpSearch').value='';el('fltSupplier').value='';syncPropertyFilters();refreshExcelTable();
    });
    document.addEventListener('click', e => {
      if(excelMenu && !e.target.closest('#excelFilterPopover, [data-filter-col]')) closeExcelFilter();

    });
    document.addEventListener('keydown', e => {
      if(excelMenu && e.key === 'Escape') {e.stopPropagation();closeExcelFilter();}
      if(excelMenu && e.key === 'Enter' && e.target === el('efSearchInput')) el('efBtnOk').click();
    });
    for(const [id,checked] of [['btnSupTabCheckAll',true],['btnSupTabUncheckAll',false]]) el(id).addEventListener('click', () => {
      state.checkedSuppliers = checked ? new Set(state.report?.suppliers.map(s=>normalizeSupName(s.supplier)) || []) : new Set();
      syncSelectedSuppliersToServer();
      if(state.report) {renderSuppliersView(state.report);populateFilterDropdowns(state.report);renderKPIs(state.report);}
    });
    document.addEventListener('input',()=>{workRevision++;setTimeout(renderSafetyStatus,0);});
    document.addEventListener('change',()=>{workRevision++;setTimeout(renderSafetyStatus,0);});
    syncExcelHeaders();
  }

  let historyEntries=[],historyIndex=-1,historyApplying=false,historyTimer=null,historyRequests=0,historyStarted=false,historyRecording=false,historyRevision=0;
  function updateActionHistoryButtons(){
    const busy=historyApplying||historyRecording||historyRequests>0||Boolean(historyTimer)||state.pendingOverrides.size>0||propertiesDirty;
    if(el('btnUndoAction'))el('btnUndoAction').disabled=busy||historyIndex<=0;
    if(el('btnRedoAction'))el('btnRedoAction').disabled=busy||historyIndex>=historyEntries.length-1;
  }
  function resetActionHistory(){historyEntries=[];historyIndex=-1;if(historyStarted)scheduleActionHistory();}
  function historyView(){
    return {ui:collectUIState(),sales12Only:state.sales12Only,unmarkedOnly:state.unmarkedOnly,comparison:state.comparison?[...state.comparison]:null,
      charts:Object.fromEntries([...document.querySelectorAll('#view-charts select,#view-charts input')].filter(input=>input.id).map(input=>[input.id,input.value]))};
  }
  function historyKey(entry){const view=JSON.parse(JSON.stringify(entry.view));delete view.ui.scrollY;delete view.ui.selectedExcelRow;delete view.ui.tableColWidths;delete view.ui.suppliersColWidths;delete view.ui.ovColWidths;return JSON.stringify({data:entry.data,view});}
  function scheduleActionHistory(){
    if(!historyStarted||historyApplying)return;historyRevision++;clearTimeout(historyTimer);historyTimer=setTimeout(recordActionHistory,400);updateActionHistoryButtons();
  }
  async function recordActionHistory(){
    historyTimer=null;
    if(historyApplying||historyRecording)return;
    if(historyRequests||state.pendingOverrides.size||propertiesDirty){scheduleActionHistory();return;}
    if(!state.report){historyEntries=[];historyIndex=-1;updateActionHistoryButtons();return;}
    historyRecording=true;updateActionHistoryButtons();const revision=historyRevision,epoch=state.clientEpoch;
    try{
      const data=await apiGet('api/action-history');
      if(revision!==historyRevision||epoch!==state.clientEpoch){scheduleActionHistory();return;}
      const entry={data,view:historyView()},key=historyKey(entry);entry.key=key;
      if(historyEntries[historyIndex]?.key===key)return;
      if(historyEntries.length && historyEntries[historyIndex].data.workbookId!==data.workbookId){historyEntries=[];historyIndex=-1;}
      historyEntries=historyEntries.slice(0,historyIndex+1);historyEntries.push(entry);historyIndex++;
      while(historyEntries.length>30 || (historyEntries.length>1 && historyEntries.reduce((sum,item)=>sum+item.key.length,0)>12*1024*1024)){historyEntries.shift();historyIndex--;}
    }catch(err){/* A failed history read must never prevent ordinary work. */}
    finally{historyRecording=false;updateActionHistoryButtons();}
  }
  function applyHistoryView(view){
    const ui=view.ui;
    state.sales12Only=view.sales12Only;state.unmarkedOnly=view.unmarkedOnly;
    state.sortKey=ui.sortKey;state.sortDir=ui.sortDir;state.selectedExcelRow=ui.selectedExcelRow;
    state.colFilters=JSON.parse(JSON.stringify(ui.colFilters||{}));
    for(const [field,key] of [['warehouse','fltWarehouses'],['group','fltGroups'],['sku','fltSkus'],['nomenclature','fltNomenclatures'],['plus','fltPlus'],['rating','fltRatings'],['status','fltStatuses']])state.msFilters[field]=new Set(ui[key]||[]);
    for(const [id,key] of [['fltSupplier','fltSupplier'],['inpSearch','searchName'],['inpSupplierFilter','fltSupplierSearch'],['ovFltWarehouse','ovFltWarehouse'],['ovFltName','ovFltName'],['ovFltRating','ovFltRating'],['ovFltSupplier','ovFltSupplier'],['ovInpSearch','ovSearch']])if(el(id))el(id).value=ui[key]||'';
    state.ovSortKey=ui.ovSortKey;state.ovSortDir=ui.ovSortDir;state.overstockLimit=ui.overstockLimit;
    state.filledOrderScopes=new Set(ui.filledOrderScopes||[]);state.autoFilledQuantities={...(ui.autoFilledQuantities||{})};state.orderTransferRows=new Set(ui.orderTransferRows||[]);state.highlightedOrderRows=new Set(ui.highlightedOrderRows||[]);state.extendedOrderSuppliers=new Set(ui.extendedOrderSuppliers||[]);
    state.stockSimilarityPercent=ui.stockSimilarityPercent??80;state.stockSearchMode=ui.stockSearchMode||'other';state.stockHintsDisabled=Boolean(ui.stockHintsDisabled);state.extendedOrderSuppliers=new Set(ui.extendedOrderSuppliers||[]);
    state.comparison=view.comparison?new Map(view.comparison):null;
    syncPropertyFilters();switchTabUI(ui.activeTab||'table');
    paramsBodyUserManaged=false;syncPlanningChrome(ui.paramsExpanded,ui.paramsExpanded);
    document.querySelectorAll('.preset-chip').forEach(button=>button.classList.toggle('active',button.dataset.preset===ui.activePreset));
    populateFilterDropdowns(state.report);el('fltSupplier').value=ui.fltSupplier||'';recomputeFilteredList();renderKPIs(state.report);renderTable();renderSuppliersView(state.report);renderOverstockView(state.report);
    for(const [id,key] of [['ovFltWarehouse','ovFltWarehouse'],['ovFltName','ovFltName'],['ovFltRating','ovFltRating'],['ovFltSupplier','ovFltSupplier'],['ovInpSearch','ovSearch']])el(id).value=ui[key]||'';
    renderOverstockView(state.report);
    for(const [id,value] of Object.entries(view.charts||{}))if(el(id))el(id).value=value;
    window.SalesCharts?.update(state.report);
    el('tableScrollContainer').scrollTop=ui.scrollY||0;if(state.filteredItems.length>VIRTUAL_THRESHOLD)renderTableBodyWindow(true);
    state.hasUnsavedChanges=true;
  }
  async function replayActionHistory(direction){
    if(historyApplying||historyRequests||historyRecording||historyTimer||state.pendingOverrides.size||propertiesDirty)return;
    const targetIndex=historyIndex+direction,target=historyEntries[targetIndex];if(!target)return;
    historyApplying=true;updateActionHistoryButtons();
    try{
      if(JSON.stringify(target.data)!==JSON.stringify(historyEntries[historyIndex].data)){
        const result=await apiPost('api/action-history',target.data);
        nomenclatureProperties=result.properties||{};acknowledgedProperties={...nomenclatureProperties};nomenclatureRecords=result.nomenclature||{};propertiesRevision++;propertiesDirty=false;retiredGlobalPropertyKeys.clear();
        state.checkedSuppliers=new Set(target.data.suppliers||[]);applyEnvelope(result.state);
      }
      applyHistoryView(target.view);historyIndex=targetIndex;showToast(direction<0?'Действие отменено':'Действие повторено');
    }catch(err){showToast(err.message);}
    finally{historyApplying=false;updateActionHistoryButtons();}
  }
  function initActionHistory(){
    historyStarted=true;
    for(const type of ['click','input','change'])document.addEventListener(type,event=>{
      if(event.target.closest('#btnUndoAction,#btnRedoAction,.toolbar-layout-menu,.toolbar-edit-layer'))return;
      scheduleActionHistory();
    },true);
    document.addEventListener('scroll',event=>{if(event.target===el('tableScrollContainer')&&!historyApplying&&!historyTimer&&historyEntries[historyIndex])historyEntries[historyIndex].view.ui.scrollY=event.target.scrollTop;},true);
    scheduleActionHistory();
  }

  // Текущая дата рядом с названием «Заказ» в верхней плашке (батч-53).
  function updateBrandDate() {
    const node = el('brandCurrentDate');
    if (node) node.textContent = new Date().toLocaleDateString('ru-RU');
  }

  async function bootstrap() {
    updateBrandDate();
    setInterval(updateBrandDate, 60000);
    el('itemsTable').style.setProperty('--item-row-height', `${VIRTUAL_ROW_HEIGHT}px`);
    initColumnResizers();
    bindEvents();
    initActionHistory();
    window.addEventListener('resize',repositionFloatingMenus,{passive:true});
    window.addEventListener('resize',()=>snapTableViewportToRows(),{passive:true});
    window.visualViewport?.addEventListener('resize',repositionFloatingMenus,{passive:true});
    window.visualViewport?.addEventListener('scroll',repositionFloatingMenus,{passive:true});
    syncWorkbookGate();
    setInterval(syncWorkbookGate,1000);
    window.addEventListener('focus',syncWorkbookGate);
    document.addEventListener('visibilitychange',syncWorkbookGate);
    try {
      const properties = await apiGet('api/properties');
      updateEtalon(properties);
      nomenclatureProperties = properties.properties || {};
      markStocks = properties.markStocks || {};
      nomenclatureRecords = properties.nomenclature || {};
      storageStatus('propertiesStorageHint',properties.lastFileName,properties.savedAt);
      acknowledgedProperties = {...nomenclatureProperties};
      const fields = await apiGet('api/column-widths');
      savedColumnWidths = fields.widths || {};
      const env = await apiGet('api/state');
      applyEnvelope(env, { initialBoot: true });
      // Восстановить все настройки программы: почту, пути, журнал заявок.
      try {
        const all = await apiGet('api/settings/load-all');
        if (all.params) state.reportParams = all.params;
        if (all.mail) state.mailSettings = all.mail;
        if (all.workbookDir !== undefined) state.saveWorkbookDir = all.workbookDir;
        if (all.etalonDir !== undefined) state.saveEtalonDir = all.etalonDir;
        if (all.journalDir !== undefined) state.saveJournalDir = all.journalDir;
        if (all.journalFound && all.orderJournal) {
          const mj = new Map();
          for (const [row, entry] of Object.entries(all.orderJournal)) mj.set(Number(row), entry);
          const byKey = new Map();
          for (const [row, entry] of mj) {
            if (entry && entry.sku) {
              const k = entry.sku + '|' + (entry.warehouse || '');
              byKey.set(k, entry);
            }
          }
          state.orderJournal = mj;
          state.orderJournalByKey = byKey;
          showToast(`Журнал заявок восстановлен: ${mj.size} записей`);
        }
      } catch (err) { /* настройки ещё не сохранялись — это нормально */ }
      // «Режим планирования» при загрузке программы всегда свёрнут.
      paramsBodyUserManaged = false;syncPlanningChrome(false, false);
      if (state.report) {await syncProperties().catch(err=>showToast(err.message));clearTimeout(historyTimer);await recordActionHistory();}
    } catch (err) {
      referenceError = err.message || 'не удалось прочитать сохранённый эталон';
      renderSafetyStatus();
      el('fileMetaLine').textContent = 'Откройте или перетащите файл Ведомости (.xlsx) для начала работы';
      showToast(err.message);
    }
  }

  bootstrap();
})();
