// Run with: NODE_PATH=<path containing jsdom> node tests/excel-filters.cjs
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const dom = new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'), {url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window, d=w.document;
const item=(row,name,stock)=>({excelRow:row,name,closingStock:stock,sku:String(row),warehouse:'Склад',group:'Группа',supplier:row === 8 ? 'Первый' : 'Второй',sumSalesLast12M:row === 10 ? 0 : 5,salesSegment:row === 8 ? 0 : 5,autoOrderQty:row === 10 ? 0 : (row === 8 ? 2 : 3),finalOrderQty:row === 10 ? 0 : (row === 8 ? 2 : 3),manualOverride:row === 10 ? 0 : (row === 8 ? 2 : 3),purchasePrice:1,monthlySales:[]});
const requests=[];
const heartbeatTimers=[];
const realInterval=w.setInterval.bind(w);
w.setInterval=(cb,ms)=>{if(ms===3000) heartbeatTimers.push(cb);return realInterval(cb,ms);};
w.fetch=async(path,options={})=>{if(path==='api/etalon/import')return {ok:true,json:async()=>({etalonLoaded:true,etalonProperties:{},properties:{},nomenclature:{}})};if(path==='api/workbook/check')return {ok:true,json:async()=>({items:3,fileName:'new.xlsx',warehouses:[],duplicates:0,noPrices:0})};if(path==='api/properties')return {ok:true,json:async()=>({properties:{},etalonLoaded:true,etalonProperties:{}})};requests.push({path,body:options.body});return ({ok:true,json:async()=>({report:{items:[item(8,'Кабель',0),item(9,'Автомат',2)],warehouses:[],groups:[],suppliers:[],periods:[],params:{},fileName:'test.xlsx'}})});};
w.scrollTo=()=>{};
const alerts=[];w.alert=message=>alerts.push(message);
new w.MutationObserver(()=>{const box=d.getElementById('safetyDialog');if(box&&!box.classList.contains('hidden'))d.getElementById('safetyDialogYes').click();}).observe(d.body,{subtree:true,attributes:true,attributeFilter:['class']});
w.eval(fs.readFileSync('internal/server/web/app.js','utf8').replace('  bootstrap();','  window.__budget={state,renderKPIs};bootstrap();'));
const tick=()=>new Promise(r=>setTimeout(r,30));
(async()=>{
 await tick();
 const referenceInput=d.getElementById('etalonFileInput');Object.defineProperty(referenceInput,'files',{configurable:true,value:[new w.File(['ref'],'Эталон.xlsx')]});referenceInput.dispatchEvent(new w.Event('change'));await tick();
for(const id of ['btnSales12','btnRelevant'])d.getElementById(id).click(); // Б59: один клик
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2,'Default excludes products without 12-month sales');
 const nameInput=d.querySelector('[data-edit-name="8"]');
 assert.equal(nameInput?.tagName,'INPUT','nomenclature editing uses a native text input');
 assert.equal(nameInput?.type,'text');
 assert.equal(nameInput?.hasAttribute('contenteditable'),false,'native input avoids contenteditable selection/paste issues');
 nameInput.dispatchEvent(new w.FocusEvent('focusin',{bubbles:true}));
 nameInput.setSelectionRange(0,nameInput.value.length);
 nameInput.setRangeText('Кабель новый Norton'); // same selection replacement used by native paste
 nameInput.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(nameInput.value,'Кабель новый Norton','pasted text replaces the selected name instead of merging with it');
 nameInput.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}));
 await tick();
 const nameRequest=requests.find(req=>req.path==='api/name-override');
 assert.ok(nameRequest,'editing a name sends it to the server');
 assert.deepEqual(JSON.parse(nameRequest.body),{excelRow:8,name:'Кабель новый Norton'});
 // Expanded Parameters can push anchors down; keep popup actions above taskbar.
 const pop=d.getElementById('excelFilterPopover'),anchor=d.querySelector('[data-filter-col="supplier"]');
 const oldAnchorRect=anchor.getBoundingClientRect,oldPopRect=pop.getBoundingClientRect,oldHeight=w.innerHeight;
 Object.defineProperty(w,'innerHeight',{configurable:true,writable:true,value:640});
 anchor.getBoundingClientRect=()=>({right:700,bottom:610});
 pop.getBoundingClientRect=()=>({height:Math.min(480,parseFloat(pop.style.maxHeight)||480),width:350});
 d.getElementById('paramsPanel').classList.remove('hidden');anchor.click();
 assert.ok(parseFloat(pop.style.top)+pop.getBoundingClientRect().height<=576,'Popup bottom leaves 64px taskbar clearance');
 w.innerHeight=480;w.dispatchEvent(new w.Event('resize'));
 assert.ok(parseFloat(pop.style.top)+pop.getBoundingClientRect().height<=416,'Resize preserves taskbar clearance');
 assert.equal(parseFloat(pop.style.maxHeight),408);
 d.getElementById('efBtnCancel').click();
 d.getElementById('paramsPanel').classList.add('hidden');anchor.getBoundingClientRect=oldAnchorRect;pop.getBoundingClientRect=oldPopRect;w.innerHeight=oldHeight;

 assert.deepEqual([...d.querySelectorAll('.row-number-cell')].map(cell=>cell.textContent),['1','2']);
 assert.ok(!d.querySelector('th[data-col="surplusStock"]'),'Запас column must be removed from the statement');
 assert.ok(![...d.querySelectorAll('#itemsTable thead th')].some(th=>th.textContent.includes('Запас')));
 const thCount=d.querySelectorAll('#itemsTable thead th').length;
 assert.equal(d.querySelector('#tableBody tr[data-row]').children.length,thCount,'Body cells must stay aligned with the headers');
 assert.equal(d.querySelector('#tableFoot td')?.colSpan,10,'Footer keeps spanning every visible lead column');
 assert.equal([...d.querySelectorAll('#itemsTable thead th')].findIndex(th=>th.classList.contains('plus-col')),0,'Plus column is first and always visible');
 assert.equal(d.getElementById('chkAllPlus'),null);
 d.querySelector('[data-filter-col="plus"]').click();
 assert.equal(d.getElementById('efFillAllPlus').textContent,'Заполнить всё');
 d.getElementById('efFillAllPlus').click();
 assert.equal(d.querySelectorAll('[data-plus-row]:checked').length,2,'Fill every displayed rating');
 d.querySelector('[data-filter-col="plus"]').click();
 d.getElementById('efFillAllPlus').click();
 assert.equal(d.querySelectorAll('[data-plus-row]:checked').length,2,'Fill is idempotent, not toggle');
 // Отмена затрагивает только текущую выборку; скрытые отметки сохраняются.
 // Б66: шапочного окна поиска нет — выборка сужается фильтром столбца («Только»).
 d.querySelector('[data-filter-col="name"]').click();
 [...d.querySelectorAll('#efOptionsList .ef-opt-row')].find(row=>row.textContent.includes('Кабель')).querySelector('[data-excel-only]').click();
 assert.deepEqual([...d.querySelectorAll('#tableBody tr[data-row]')].map(tr=>tr.dataset.row),['8'],'Фильтр номенклатуры оставил только «Кабель»');
 d.querySelector('[data-filter-col="plus"]').click();
 assert.equal(d.getElementById('efClearAllPlus').textContent,'Отменить');
 for(let i=0;i<3;i++) d.getElementById('efClearAllPlus').click();
 assert.ok(d.querySelectorAll('[data-plus-row]:checked').length>0,'First three clicks do not clear');
 d.getElementById('efClearAllPlus').click();
 assert.equal(d.querySelectorAll('[data-plus-row]:checked').length,0);
 d.getElementById('btnClearAllExcelFilters').click();
 assert.equal(d.querySelector('[data-plus-row="9"]').checked,true,'Hidden marks must be preserved');
 d.querySelector('[data-filter-col="plus"]').click();
 for(let i=0;i<3;i++) d.getElementById('efClearAllPlus').click();
 assert.ok(d.querySelectorAll('[data-plus-row]:checked').length>0,'First three clicks do not clear');
 d.getElementById('efClearAllPlus').click();
 assert.equal(d.querySelectorAll('[data-plus-row]:checked').length,0);

 const paramsButton = d.getElementById('btnToggleAdvanced');
 assert.ok(paramsButton.closest('.topbar-actions'));
 for (const id of ['btnDownloadXlsx','btnTheme','btnPrintOrder']) assert.equal(d.getElementById(id),null);
 for (const id of ['btnHelp','btnDownloadOrders','btnCheckZeroRating','btnActiveFilter']) assert.equal(d.getElementById(id),null);

 assert.equal(paramsButton.textContent,'Параметры ▸');
 assert.ok(d.getElementById('paramsPanel').classList.contains('hidden'));
 assert.ok(d.querySelector('.presets-bar').closest('#paramsPanel'));
 for(let i=0;i<3;i++) paramsButton.click();
 paramsButton.click();
 assert.equal(paramsButton.getAttribute('aria-expanded'),'true');
 assert.deepEqual(alerts,[],'No native alert may block the heartbeat');
 assert.equal(d.getElementById('adminNoticeModal').classList.contains('hidden'),false);
 assert.equal(d.getElementById('adminNoticeTitle').textContent,'Только для Администратора');
 // Five heartbeat ticks (15 seconds) while the notice remains open must still reach the server.
 for(let i=0;i<5;i++) for(const cb of heartbeatTimers) cb();
 await tick();
 assert.ok(requests.filter(r=>r.path==='api/heartbeat').length>=5);
 d.getElementById('btnAdminNoticeOk').click();
 assert.ok(d.getElementById('adminNoticeModal').classList.contains('hidden'));
 await tick();
 assert.equal(d.getElementById('btnSaveProperties'),null,'Manual properties save was removed');
 assert.ok(d.getElementById('btnSaveFields').closest('#paramsPanel'));
 assert.ok(d.getElementById('btnConfigurePanel').closest('#etalonActions'),'Configuration sits on the fields toolbar');
 assert.equal(d.getElementById('paramsPanel').classList.contains('hidden'),false);
 assert.equal(d.getElementById('paramsBody').classList.contains('hidden'),true,'Б59: «Конфигурация» при открытии «Параметров» по умолчанию свёрнута');
 paramsButton.click();
 assert.equal(paramsButton.getAttribute('aria-expanded'),'false','One click closes the open panel');
 assert.ok(d.getElementById('paramsPanel').classList.contains('hidden'));
 assert.ok(d.getElementById('paramsBody').classList.contains('hidden'));
 // «Конфигурация» toggles only the planning-mode body while the whole panel stays collapsed.
 d.getElementById('btnConfigurePanel').click();
 assert.ok(d.getElementById('paramsPanel').classList.contains('hidden'),'Panel itself stays hidden');
 assert.equal(d.getElementById('paramsBody').classList.contains('hidden'),false,'Only the planning body is revealed');
 d.getElementById('btnConfigurePanel').click();
 assert.ok(d.getElementById('paramsBody').classList.contains('hidden'));
 for(let i=0;i<3;i++) {
  paramsButton.click();
  assert.equal(paramsButton.getAttribute('aria-expanded'),'false','Reopening still requires four clicks');
 }
 paramsButton.click();
 assert.equal(paramsButton.getAttribute('aria-expanded'),'true');
 d.getElementById('btnAdminNoticeOk').click();
 paramsButton.click();
 assert.equal(paramsButton.getAttribute('aria-expanded'),'false','Close resets the opening counter');

 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2);
 d.querySelector('[data-filter-col="name"]').click();
 d.getElementById('efSearchInput').value='Каб';
 d.getElementById('efSearchInput').dispatchEvent(new w.Event('input'));
 assert.equal(d.querySelectorAll('[data-excel-value]').length,1);
 d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1);
 assert.ok(d.querySelector('th[data-col="name"]').classList.contains('is-col-filtered'));
 d.querySelector('[data-filter-col="name"]').click();
 d.getElementById('efSelectAllChk').checked=false;
 d.getElementById('efSelectAllChk').dispatchEvent(new w.Event('change'));
 d.getElementById('efBtnCancel').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1,'Cancel preserves filter');
 d.getElementById('btnClearAllExcelFilters').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2);
 d.querySelector('[data-filter-col="closingStock"]').click();
 d.getElementById('efSelectAllChk').checked=false;
 d.getElementById('efSelectAllChk').dispatchEvent(new w.Event('change'));
 d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,0,'Empty selection must show no rows');
 d.getElementById('btnClearAllExcelFilters').click();
 // Б66: окна поиска на «морде» столбца «Номенклатура» нет; поиск — в фильтре столбца.
 assert.equal(d.getElementById('inpSearch'),null,'Б66: поле поиска в шапке столбца убрано');
 assert.ok(!d.querySelector('th[data-col="name"] input'),'В шапке номенклатуры нет поля ввода');
 d.querySelector('[data-filter-col="name"]').click();
 assert.ok(!d.querySelector('#excelFilterPopover .ef-search-section').classList.contains('hidden'),'Поиск в фильтре номенклатуры на месте');
 const efSearch=d.getElementById('efSearchInput');efSearch.value='Каб';efSearch.dispatchEvent(new w.Event('input'));
 assert.ok([...d.querySelectorAll('#efOptionsList .ef-opt-row')].every(row=>row.textContent.includes('Каб')),'Поиск в фильтре сужает список номенклатуры');
 d.getElementById('efBtnCancel').click();
 assert.ok(d.getElementById('budgetInlineCard').closest('.tabs-bar'));
 d.querySelector('[data-filter-col="supplier"]').click();
 assert.equal(d.querySelector('#efBudgetSuppliers'),null);
 assert.equal(d.querySelectorAll('[data-supplier-budget]').length,0);assert.equal(d.querySelectorAll('[data-supplier-clear]').length,2);
 d.querySelector('[data-supplier-sum-sort="desc"]').click();
 assert.deepEqual([...d.querySelectorAll('[data-supplier-current]')].map(btn=>btn.dataset.supplierCurrent),['Второй','Первый']);
 assert.equal(d.getElementById('excelFilterPopover').classList.contains('hidden'),false);
 d.querySelector('[data-supplier-sum-sort="asc"]').click();
 assert.deepEqual([...d.querySelectorAll('[data-supplier-current]')].map(btn=>btn.dataset.supplierCurrent),['Первый','Второй']);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/,'All supplier orders contribute without budget checkmarks');
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2);
 assert.match(d.querySelector('[data-supplier-current="Первый"]').parentElement.textContent,/2,00/);
 const supplierRow=d.querySelector('[data-supplier-clear="Первый"]').parentElement;
 assert.deepEqual([...supplierRow.children].map(x=>x.tagName),['INPUT','BUTTON','SPAN','BUTTON']);
 assert.equal(supplierRow.firstElementChild.dataset.excelValue,'Первый');
 const setVisible=(supplier,checked)=>{
  const input=d.querySelector(`#efOptionsList [data-excel-value="${supplier}"]`);
  input.checked=checked;input.dispatchEvent(new w.Event('change',{bubbles:true}));
 };
 setVisible('Первый',false);
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2,'Visibility draft applies only with OK');
 d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1);
 assert.match(d.querySelector('#tableBody tr[data-row]').textContent,/Второй/);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/,'Visibility must not change budget');
 d.querySelector('[data-filter-col="supplier"]').click();
 assert.equal(d.querySelector('[data-excel-value="Первый"]').checked,false);
 setVisible('Первый',true);
 d.getElementById('efBtnCancel').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1,'Cancel preserves applied visibility');
 d.querySelector('[data-filter-col="supplier"]').click();
 setVisible('Первый',true);
 d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2,'Multiple suppliers can be displayed together');
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/);
 d.querySelector('[data-filter-col="supplier"]').click();
 const selectAll=d.getElementById('efSelectAllChk');selectAll.checked=false;
 selectAll.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.ok(d.querySelector('[data-supplier-clear="Первый"]'),'Select-all controls only visibility');
 d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,0,'No visibility selections yields an empty table');
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/);
 d.querySelector('[data-filter-col="supplier"]').click();
 d.getElementById('efClearCol').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,2);
 d.querySelector('[data-filter-col="supplier"]').click();
 d.querySelector('[data-supplier-current="Первый"]').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1);
 assert.equal(d.getElementById('currentSupplierName').textContent,'Первый');
 assert.match(d.getElementById('currentSupplierSum').textContent,/2,00/);
 // Фильтр другого поставщика не должен обнулять общий бюджет отмеченных.
 d.querySelector('[data-filter-col="supplier"]').click();
 d.querySelector('[data-supplier-current="Второй"]').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,1);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/);
 assert.equal(d.getElementById('currentSupplierName').textContent,'Второй');
 assert.match(d.getElementById('currentSupplierSum').textContent,/3,00/);
 // Два поставщика в фильтре: бейдж показывает «Выбрано поставщиков: 2» и суммарный заказ
 // выбранных, а не поставщика последней выделенной строки (регрессия: оставался прежний заказ).
 const bState=w.__budget.state,bRender=w.__budget.renderKPIs;
 bState.colFilters.supplier=['Первый','Второй'];bRender(bState.report);
 assert.equal(d.getElementById('currentSupplierName').textContent,'Выбрано поставщиков: 2');
 assert.match(d.getElementById('currentSupplierSum').textContent,/5,00/);
 bState.colFilters.supplier=['Второй'];bRender(bState.report);
 assert.equal(d.getElementById('currentSupplierName').textContent,'Второй');
 assert.match(d.getElementById('currentSupplierSum').textContent,/3,00/);
 // Даже пустая выборка строк не влияет на бюджет.
 // Б66: пустая выборка — снятие всех галочек в фильтре номенклатуры.
 d.querySelector('[data-filter-col="name"]').click();
 const efAll=d.getElementById('efSelectAllChk');efAll.checked=false;efAll.dispatchEvent(new w.Event('change',{bubbles:true}));d.getElementById('efBtnOk').click();
 assert.equal(d.querySelectorAll('#tableBody tr[data-row]').length,0);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/);
 d.getElementById('btnClearAllExcelFilters').click();
 d.querySelector('[data-filter-col="supplier"]').click();
 w.__budget.state.checkedSuppliers.clear();w.__budget.renderKPIs(w.__budget.state.report);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/,'No supplier checkmarks must not zero budget');
 w.__budget.state.checkedSuppliers.add('Первый');w.__budget.renderKPIs(w.__budget.state.report);
 assert.match(d.getElementById('kpiOrderCost').textContent,/5,00/,'Partial supplier checkmarks must not reduce budget');
 // Save relative widths, then load another base: saved fields override default columns.
 const table=d.getElementById('itemsTable');
 table.querySelector('colgroup')?.remove();
 const cg=d.createElement('colgroup');
 const heads=[...table.querySelectorAll('thead tr:first-child th')];
 for(let i=0;i<heads.length;i++){const col=d.createElement('col');col.style.width=`${i+1}%`;cg.appendChild(col);}
 table.prepend(cg);table.classList.add('table-manual-cols');
 d.getElementById('btnSaveFields').click();await tick();
 const saved=JSON.parse(w.localStorage.getItem('ostatki.savedColumnWidths.v1'));
 assert.equal(saved.itemsTable.length,heads.length);
 const input=d.getElementById('fileInput');
 Object.defineProperty(input,'files',{configurable:true,value:[new w.File(['x'],'new.xlsx')]});
 input.dispatchEvent(new w.Event('change'));await tick();
 const restored=[...table.querySelectorAll('colgroup col')].map(col=>parseFloat(col.style.width));
 // Батч-34: «+» — первая колонка, восстанавливается вместе с сохранёнными ширинами.
 assert.equal(restored.length,heads.length,'Plus column is restored with saved widths');
 assert.ok(Math.abs(restored.reduce((a,b)=>a+b,0)-100)<0.001,'Restored widths fit viewport');
 assert.ok(Math.abs(restored[1]/restored[0]-2)<0.001);
 console.log('Excel filter interactions passed');w.close();
})().catch(e=>{console.error(e);w.close();process.exitCode=1;});
