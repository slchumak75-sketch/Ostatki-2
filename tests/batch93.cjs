const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Б93: «Противоречие» вместо «ОК» (один ключ совпал — второй разный; ключ
// совпал, но названия похожи меньше процента противоречия), процент
// противоречия выставляется в окне и таблица переписывается сразу, галочка
// «Только противоречия», ключ «0» = нет данных, к наименованию не переходим,
// если штрихкод или артикул не ноль; анализ дублей — продажи за 36 месяцев.
const dom=new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'),{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;
w.localStorage.setItem('ostatki.dupThreshold.v1','85'); // Б95: старый порог не перебивает новый дефолт 100%
w.scrollTo=()=>{};w.setInterval=()=>1;
const periods=Array.from({length:48},(_,i)=>({label:`М${i+1}`}));
const mk=(excelRow,sku,barcode,name,warehouse,monthlySales)=>({excelRow,sku,barcode,name,warehouse,group:'Группа',supplier:'Поставщик',closingStock:5,sumSalesLast12M:0,salesSegment:3,purchasePrice:2,monthlySales,autoOrderQty:0,finalOrderQty:0,manualOverride:null});
const full36=Array(36).fill(1);
const sale36=(idx)=>{const a=Array(36).fill(0);a[idx]=3;return a;};
const items=[
 mk(41,'AVSSS-048','6920001002046','Шланг душевой 1/2*1/2 150см.','Мир',full36), // как на снимке: всё разное — пары нет
 mk(42,'AVSSS-117','6976215886064','Шланг душевой 1/2*1/2 150см.','Мир',full36),
 mk(43,'100','555','Грунт акриловый 1л','Мир',full36),
 mk(44,'101','555','Грунт акриловый 1л','Мир',full36),   // штрихкод совпал, артикул разный — противоречие
 mk(45,'200','666','Эмаль акриловая 1л','Мир',full36),
 mk(46,'200','777','Эмаль акриловая 1л','Мир',full36),   // артикул совпал, штрихкод разный — противоречие
 mk(47,'300','888','Кран шаровый ду15','Мир',full36),
 mk(48,'300','888','Кран американка ду15','Мир',full36),  // ключи равны, названия 55% — противоречие при 70
 mk(49,'0','0','Краска белая 1л','Мир',full36),           // ключи нули = нет данных
 mk(50,'0','0','Краска бел 1л','Мир',full36),             // пара по названию 88%
 mk(51,'400','999','Лак паркетный 1л','Мир',sale36(19)),  // продавался 16 мес назад: в 36-мес анализе участвует
 mk(52,'400','999','Лак паркетный 1л','Мир',full36),
 mk(53,'500','121','Грунтовка глубокая 5л','Мир',[...Array(4).fill(0),5,...Array(43).fill(0)]), // продавался 44 мес назад — вне анализа
 mk(54,'500','121','Грунтовка глубокая 5л','Мир',full36),
];
const report={fileName:'Т.xlsx',items,periods,params:{},warehouses:[],groups:[],suppliers:[]};
w.fetch=async(path)=>{
 if(path==='api/properties')return {ok:true,json:async()=>({properties:{},etalonLoaded:false})};
 return {ok:true,json:async()=>({report})};
};
w.eval(fs.readFileSync('internal/server/web/app.js','utf8'));
const tick=(ms=90)=>new Promise(r=>setTimeout(r,ms));
const rowsText=(id)=>[...d.querySelectorAll(`#${id} tr`)].map(tr=>tr.textContent);
const pairRow=(needle)=>[...d.querySelectorAll('#dupResults tbody tr')].find(tr=>tr.textContent.includes(needle)&&tr.lastElementChild.getAttribute('rowspan')==='2');
const pairMatch=row=>row.children[row.children.length-2].textContent;const pairNote=row=>row.lastElementChild.textContent;
const applyScanFilter=async(type,key,query)=>{d.querySelector(`[data-scan-filter-col="${type}:${key}"]`).click();await tick();const all=d.getElementById('scanEfSelectAll');if(all.checked){all.checked=false;all.dispatchEvent(new w.Event('change',{bubbles:true}));}const search=d.getElementById('scanEfSearch');search.value=query;search.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();const select=d.getElementById('scanEfSelectAll');select.checked=true;select.dispatchEvent(new w.Event('change',{bubbles:true}));d.getElementById('scanEfOk').click();await tick();};
(async()=>{try{
 await tick();
 d.getElementById('btnDuplicates').click();await tick();
 assert.equal(d.getElementById('dupThreshold').value,'100','Б95: новый дефолт совпадения — 100%, прежнее сохранённое 85% не применяется');
 d.getElementById('dupThreshold').value='85';d.getElementById('dupThreshold').dispatchEvent(new w.Event('input',{bubbles:true}));await tick(160);
 const head=[...d.querySelectorAll('#dupResults thead th')].map(th=>th.textContent).join('|');
 assert.match(head,/Продажи 12 мес/,'Б96: показывается продажа за 12 месяцев, анализ остаётся за 36');
 let txt=rowsText('dupResults').join(' ');
 assert.ok(!txt.includes('Шланг душевой'),'Б93: разные штрихкод и артикул — пары в таблице нет (случай со снимка)');
 assert.ok(!txt.includes('Грунтовка глубокая'),'Б93: продавался 44 мес назад — вне 36-месячного анализа');
 assert.ok(txt.includes('Лак паркетный 1л'),'Б93: продавался 16 мес назад — в анализе участвует');
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 5/,'Б93: пять пар: 3 противоречия, процентная и ОК');
 assert.match(pairMatch(pairRow('555')),/Противоречие/,'Б93: штрихкод совпал, артикул разный — «Противоречие»');
 assert.match(pairNote(pairRow('555')),/штрихкод совпал, артикул разный/,'Б93: причина подписана');
 assert.match(pairMatch(pairRow('666')),/Противоречие/,'Б93: артикул совпал, штрихкод разный — «Противоречие»');
 assert.match(pairMatch(pairRow('888')),/Противоречие/,'Б93: названия похожи меньше 70% — «Противоречие» вместо ОК');
 assert.match(pairMatch(pairRow('999')),/ОК/,'Б93: ключи и название совпали — «ОК»');
 assert.match(pairMatch(pairRow('Краска бел 1л')||pairRow('Краска белая 1л')),/87%/,'Б93: нулевые ключи — пара по названию 87%');
 // Фильтры и раздельные колонки совпадения/примечания.
 assert.ok(!d.getElementById('dupOnlyContra'),'Б94: лишняя отдельная галочка «Только противоречия» удалена');
 assert.ok(!d.getElementById('dupWhSelect')&&!d.getElementById('staleWhSelect'),'Б94: отдельные выпадающие списки «Все склады» удалены');
 assert.match(head,/Совпадение.*Примечание/,'Б94: основание совпадения в отдельной колонке');
 assert.match(head,/Наименование.*Рейтинг.*Продажи 12 мес.*Остаток/,'Б96: рейтинг после имени, затем продажи и остаток');
 assert.ok([...d.querySelectorAll('#dupResults thead th')].findIndex(th=>th.textContent.includes('Рейтинг'))===[...d.querySelectorAll('#dupResults thead th')].findIndex(th=>th.textContent.includes('Наименование'))+1,'Б96: рейтинг сразу после наименования');
 assert.match(head,/Цена/,'Б94: в таблице есть закупочная цена');
 assert.ok(d.querySelector('#dupResults [data-scan-filter-col="dup:warehouse"]'),'Б96: фильтр воронкой в заголовке таблицы');
 assert.ok(!d.querySelector('#dupResults .scan-filter-row'),'Б96: отдельной строки странных текстовых фильтров больше нет');
 assert.doesNotMatch(fs.readFileSync('internal/server/web/app.js','utf8'),/pairs\.slice\(0, ?1000\)|g\.length > 300/,'Б94: результаты дублей не ограничены 1000 парами или 300 кандидатами');
 await applyScanFilter('dup','name','американка');
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 1/,'Б96: Excel-меню фильтра с поиском ограничивает пары');
 d.querySelector('#dupResults [data-scan-filter-col="dup:name"]').click();await tick();d.getElementById('scanEfClear').click();await tick();
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар: 5/,'Б96: очистка Excel-фильтра возвращает пары');
 // Процент противоречия меняется — таблица переписывается сразу: 70 -> 40.
 const cp=d.getElementById('dupContraPct');
 assert.ok(cp,'Б93: поле процента противоречия есть');
 cp.value='40';cp.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();
 assert.match(pairMatch(pairRow('888')),/ОК/,'Б93: при проценте противоречия 40 сходства 61% хватает на «ОК»');
 assert.ok(!/Противоречие/.test(pairMatch(pairRow('888'))),'Б93: противоречие ушло при смене процента');
 // В окне неактуальных тоже цены и рейтинг, фильтры работают в самой шапке.
 d.getElementById('btnStaleProducts').click();await tick();
 const staleHead=[...d.querySelectorAll('#staleResults thead th')].map(th=>th.textContent).join('|');
 assert.match(staleHead,/Наименование.*Рейтинг.*Остаток.*Цена.*Розничная цена/,'Б96: рейтинг после имени, цена и розница сразу после остатка');
 assert.ok(d.querySelector('#staleResults [data-scan-filter-col="stale:warehouse"]'),'Б96: Excel-фильтр неактуальных в шапке');
 await applyScanFilter('stale','name','Грунтовка');
 assert.match(d.getElementById('staleCount').textContent,/Найдено: 1/,'Б94: фильтр неактуальных применяется живьём');
 const staleRow=[...d.querySelectorAll('#staleResults tbody tr')].find(tr=>tr.style.display!=='none');
 assert.match(staleRow.textContent,/Грунтовка глубокая/,'Б94: найденная строка соответствует фильтру');
 console.log('BATCH-93/96: contradiction, 36-month matching, Excel filters, columns/prices/rating: OK');
}catch(e){console.error(e);process.exitCode=1;}finally{w.close();}})();
