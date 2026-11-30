const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Б92: жёсткий порядок сравнения дублей (штрихкод → артикул → наименование;
// разные штрихкод/артикул — «ОК» не бывает), посимвольный процент сходства,
// выбор склада в обоих окнах, список неактуальных без обрезки «первых 500»
// и без исключения по isNew эталона.
const dom=new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'),{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;
w.scrollTo=()=>{};w.setInterval=()=>1;
const periods=Array.from({length:24},(_,i)=>({label:`М${i+1}`}));
const mk=(excelRow,sku,barcode,name,warehouse,sum12,closingStock,monthlySales)=>({excelRow,sku,barcode,name,warehouse,group:'Группа',supplier:'Поставщик',closingStock,sumSalesLast12M:sum12,salesSegment:3,purchasePrice:2,monthlySales,autoOrderQty:0,finalOrderQty:0,manualOverride:null});
const full=Array(24).fill(1);
const silentSales=(sold,silent)=>[...Array(sold).fill(1),...Array(silent).fill(0)];
const items=[
 // --- дубли ---
 mk(21,'001','111','Краска белая 1л','Мир',10,5,full),
 mk(22,'001','111','Краска бел 1л','Мир',6,3,full),       // штрихкод+артикул равны → «ОК» (штрихкод)
 mk(23,'002','222','Эмаль белая 1л','Мир',4,2,full),
 mk(24,'002','333','Эмаль белая 1л','Мир',3,7,full),      // артикул равен, штрихкод разный → «Противоречие»
 mk(25,'','','Лак паркетный 1л','Мир',8,4,full),
 mk(26,'','','Лак паркетный 1л','Мир',9,6,full),          // сравнивать нечего → название → «ОК»
 mk(27,'005','','Шпатлевка финишная 1кг','Мир',5,2,full),
 mk(28,'005','','Шпатлевка финишная 1 кг','Мир',5,2,full), // артикул равен → «ОК» (артикул)
 mk(29,'006','444','Краска белая 1л','Кореличи',7,1,full),
 mk(30,'006','444','Краска белая 1л','Кореличи',7,1,full), // пара на другом складе
 // --- неактуальные ---
 mk(31,'s7','b7','Товар молчит 7','Кореличи',0,5,silentSales(17,7)),
 mk(32,'s8','b8','Товар молчит 8','Мир',0,5,silentSales(16,8)),   // эталон: остаток вырос — скрыть
 mk(33,'s9','b9','Товар молчит 9','Мир',0,5,silentSales(15,9)),
 mk(34,'s10','b10','Товар молчит 10','Мир',0,5,silentSales(14,10)),
 mk(35,'s21','b21','Товар молчит 21','Мир',0,3,silentSales(3,21)),
];
// 600 «старых» позиций поверх: раньше список обрезался первыми 500 строками.
for(let i=0;i<600;i++)items.push(mk(100+i,'m'+i,'mb'+i,'Массовый товар '+i,'Мир',0,1,silentSales(3,21)));
const report={fileName:'Т.xlsx',items,periods,params:{},warehouses:[],groups:[],suppliers:[]};
w.fetch=async(path)=>{
 if(path==='api/properties')return {ok:true,json:async()=>({properties:{},etalonLoaded:true})};
 if(path==='api/etalon/compare')return {ok:true,json:async()=>({rows:[
   {excelRow:31,isNew:true,stockIncreased:false},   // нет в эталоне — но это НЕ «новый»: показываем
   {excelRow:32,isNew:false,stockIncreased:true},   // остаток вырос — скрываем
 ]})};
 return {ok:true,json:async()=>({report})};
};
w.eval(fs.readFileSync('internal/server/web/app.js','utf8'));
const tick=(ms=90)=>new Promise(r=>setTimeout(r,ms));
const rowsText=(id)=>[...d.querySelectorAll(`#${id} tr`)].map(tr=>tr.textContent);
// Первая строка пары: только у неё последняя ячейка — совпадение (rowspan=2).
const pairRow=(needle)=>[...d.querySelectorAll('#dupResults tbody tr')].find(tr=>tr.textContent.includes(needle)&&tr.lastElementChild.getAttribute('rowspan')==='2');
const applyScanFilter=async(type,key,query)=>{d.querySelector(`[data-scan-filter-col="${type}:${key}"]`).click();await tick();const all=d.getElementById('scanEfSelectAll');if(all.checked){all.checked=false;all.dispatchEvent(new w.Event('change',{bubbles:true}));}const search=d.getElementById('scanEfSearch');search.value=query;search.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();const select=d.getElementById('scanEfSelectAll');select.checked=true;select.dispatchEvent(new w.Event('change',{bubbles:true}));d.getElementById('scanEfOk').click();await tick();};
(async()=>{try{
 await tick();
 // --- каскад совпадений ---
 d.getElementById('btnDuplicates').click();await tick();
 assert.match(pairRow('111').children[pairRow('111').children.length-2].textContent,/ОК/,'Б92: равный штрихкод — «ОК»');
 assert.match(pairRow('111').lastElementChild.textContent,/штрихкод/,'Б92: основание — штрихкод');
 assert.match(pairRow('222').children[pairRow('222').children.length-2].textContent,/Противоречие/,'Б93: артикул совпал, штрихкод разный — «Противоречие»');
 assert.match(pairRow('222').lastElementChild.textContent,/артикул совпал, штрихкод разный/,'Б93: причина противоречия подписана');
 assert.match(pairRow('Лак паркетный 1л').children[pairRow('Лак паркетный 1л').children.length-2].textContent,/ОК/,'Б92: сравнивать нечего — название даёт «ОК»');
 assert.match(pairRow('Лак паркетный 1л').lastElementChild.textContent,/наименование/,'Б92: основание — наименование');
 assert.match(pairRow('Шпатлевка финишная 1кг').children[pairRow('Шпатлевка финишная 1кг').children.length-2].textContent,/ОК/,'Б92: равный артикул — «ОК»');
 assert.match(pairRow('Шпатлевка финишная 1кг').lastElementChild.textContent,/артикул/,'Б92: основание — артикул');
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 5/,'Б92: всего пять пар');
 // --- Excel-меню фильтра столбца, как в «Ведомости» ---
 assert.ok(d.querySelector('#dupResults [data-scan-filter-col="dup:warehouse"]'),'Б96: в заголовке кнопка Excel-фильтра');
 assert.ok(!d.querySelector('#dupResults .scan-filter-row'),'Б96: странная строка текстовых полей убрана');
 await applyScanFilter('dup','warehouse','Кореличи');
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 1/,'Б96: фильтр заголовка оставляет одну пару');
 assert.ok(![...d.querySelectorAll('#dupResults tbody tr')].filter(tr=>tr.style.display!=='none').map(tr=>tr.textContent).join(' ').includes('Эмаль'),'Б96: чужие склады отфильтрованы');
 d.querySelector('#dupResults [data-scan-filter-col="dup:warehouse"]').click();await tick();d.getElementById('scanEfClear').click();await tick();
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 5/,'Б96: очистка фильтра возвращает все пары');
 d.getElementById('btnDupOk').click();await tick();
 // --- неактуальные: полнота списка, эталон, склад ---
 d.getElementById('btnStaleProducts').click();await tick(200);
 let txt=[...d.querySelectorAll('#staleResults tbody tr')].filter(tr=>tr.style.display!=='none').map(tr=>tr.textContent).join(' ');
 assert.ok(txt.includes('Товар молчит 7'),'Б92: товар с 7 месяцами молчания в списке (не отрезан)');
 assert.ok(txt.includes('Товар молчит 9')&&txt.includes('Товар молчит 10'),'Б92: 9 и 10 месяцев тоже в списке');
 assert.ok(!txt.includes('Товар молчит 8'),'Б92: выросший остаток по эталону скрыт');
 // (молчит-7 есть в списке, хотя его нет в эталоне: isNew больше не исключает)
 assert.match(d.getElementById('staleCount').textContent,/Найдено: 60[0-9]/,'Б92: список полный, без обрезки 500');
 assert.ok(d.querySelector('#staleResults [data-scan-filter-col="stale:warehouse"]'),'Б96: Excel-фильтр есть в шапке неактуальных');
 await applyScanFilter('stale','warehouse','Кореличи');
 txt=[...d.querySelectorAll('#staleResults tbody tr')].filter(tr=>tr.style.display!=='none').map(tr=>tr.textContent).join(' ');
 assert.ok(txt.includes('Товар молчит 7'),'Б96: по фильтру склада Кореличи виден его товар');
 assert.ok(!txt.includes('Массовый товар'),'Б96: чужие склады отфильтрованы');
 assert.match(d.getElementById('staleCount').textContent,/Найдено: 1/,'Б96: на складе Кореличи один неактуальный');
 console.log('BATCH-92/96: cascade match + Excel header filters + full stale list: OK');
}catch(e){console.error(e);process.exitCode=1;}finally{w.close();}})();
