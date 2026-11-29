const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Б91: исправления окон «Задвоенный товар»/«Неактуальный товар» (релиз 7.35):
// «ОК» — только за настоящее полное совпадение; галочка «неактуальный» («+»);
// таблицы на весь экран; живое обновление без «Найти заново»; у неактуальных
// убран столбец продаж; в обоих окнах — «Сохранить в Excel».
const dom=new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'),{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;
w.scrollTo=()=>{};w.setInterval=()=>1;
w.URL.createObjectURL=()=>'blob:fake';w.URL.revokeObjectURL=()=>{};
const periods=Array.from({length:12},(_,i)=>({label:`2026-${String(i+1).padStart(2,'0')}`}));
const mk=(excelRow,sku,barcode,name,warehouse,sum12,closingStock,monthlySales)=>({excelRow,sku,barcode,name,warehouse,group:'Группа',supplier:'Поставщик',closingStock,sumSalesLast12M:sum12,salesSegment:3,purchasePrice:2,monthlySales,autoOrderQty:0,finalOrderQty:0,manualOverride:null});
const quiet=Array(12).fill(0);
const items=[
 mk(8,'100','4600001','Клей Titebond 500мл','Мир',10,5,Array(12).fill(1)),  // бренд латиницей: подпись как у 9
 mk(9,'101','4600002','Клей UHU 500мл','Мир',6,3,Array(12).fill(1)),        // название ОТЛИЧАЕТСЯ — не «ОК»
 mk(10,'102','4600003','Краска белая 1л','Мир',4,2,Array(12).fill(1)),
 mk(11,'103','4600004','Краска бел 1л','Мир',3,7,Array(12).fill(1)),         // «бел»/«белая» — не полное совпадение
 mk(12,'200','4600010','Грунтовка глубокая 5л','Мир',8,4,Array(12).fill(1)),
 mk(13,'201','4600011','Грунтовка глубокая 5л','Мир',9,6,Array(12).fill(1)), // название совпало целиком — «ОК»
 mk(16,'300','4600020','Краска белая матовая 1л','Мир',5,2,Array(12).fill(1)), // похожа на 10/11 на 80%
 mk(14,'007','777','Гвозди 100мм','Мир',10,40,[5,5,0,0,0,0,0,0,0,0,0,0]),    // неактуальный: молчит 10 мес
 mk(15,'008','888','Шурупы 50мм','Мир',0,25,quiet),                            // новый
];
const report={fileName:'Т.xlsx',items,periods,params:{},warehouses:[],groups:[],suppliers:[]};
const fetchCalls=[];
w.fetch=async(path,opts={})=>{
 fetchCalls.push({path,opts});
 if(path==='api/export/scan-table')return {ok:true,blob:async()=>new w.Blob(['xlsx']),headers:{get:(h)=>/content-disposition/i.test(h)?"attachment; filename*=UTF-8''scan.xlsx":null},json:async()=>({})};
 if(path==='api/properties')return {ok:true,json:async()=>({properties:{},etalonLoaded:false})};
 return {ok:true,json:async()=>({report})};
};
w.eval(fs.readFileSync('internal/server/web/app.js','utf8'));
const css=fs.readFileSync('internal/server/web/styles.css','utf8');
const tick=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const rowsText=(id)=>[...d.querySelectorAll(`#${id} tr`)].map(tr=>tr.textContent);
(async()=>{try{
 await tick();
 // Кнопок «Найти заново»/«Показать» больше нет; экспорт есть.
 assert.equal(d.getElementById('btnDupRescan'),null,'Б91: кнопки «Найти заново» нет');
 assert.equal(d.getElementById('btnStaleRescan'),null,'Б91: кнопки «Показать» нет');
 assert.ok(d.getElementById('btnDupExport'),'Б91: кнопка Excel у задвоенных');
 assert.ok(d.getElementById('btnStaleExport'),'Б91: кнопка Excel у неактуальных');
 // Таблица на весь экран.
 assert.ok(css.includes('#dupModal, #staleModal { padding: 0; }'),'Б92: окно ровно на весь экран, кнопки не закрыты');
 // Задвоенный товар при пороге 85.
 d.getElementById('btnDuplicates').click();await tick();
 let txt=rowsText('dupResults').join(' ');
 assert.ok(txt.includes('Грунтовка глубокая 5л'),'Б91: точная пара по названию показана');
 const gruntRow=[...d.querySelectorAll('#dupResults tbody tr')].find(tr=>tr.textContent.includes('Грунтовка'));
 assert.match(gruntRow.lastElementChild.textContent,/99%/,'Б92: названия одинаковы, но артикул и штрихкод разные — 99%, не «ОК»');
 assert.ok(!/ОК/.test(gruntRow.lastElementChild.textContent),'Б92: при разных артикулах «ОК» не бывает');
 assert.ok(!txt.includes('Titebond'),'Б92: пара на 58% скрыта при пороге 85');
 assert.ok(!txt.includes('матовая'),'Б92: пара на 65% скрыта при пороге 85');
 // Живое обновление по событию input (без change и без кнопки).
 const th=d.getElementById('dupThreshold');th.value='50';
 th.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();
 txt=rowsText('dupResults').join(' ');
 const titeRow=[...d.querySelectorAll('#dupResults tbody tr')].find(tr=>tr.textContent.includes('Titebond'));
 assert.ok(titeRow,'Б92: пара с разными брендами показана при низком пороге');
 assert.match(titeRow.lastElementChild.textContent,/58%/,'Б92: процент посимвольный (Левенштейн), а не 99 за подпись');
 assert.ok(!/ОК/.test(titeRow.lastElementChild.textContent),'Б92: разным названиям и штрихкодам «ОК» не ставится');
 assert.ok(txt.includes('матовая'),'Б91: таблица переписалась сразу при смене порога');
 // Галочки «неактуальный» есть у каждой строки.
 assert.ok(d.querySelectorAll('#dupResults input[data-scan-mark]').length>=6,'Б91: галочки в таблице задвоенных');
 // Экспорт задвоенных.
 fetchCalls.length=0;
 d.getElementById('btnDupExport').click();await tick(150);
 const expCall=fetchCalls.find(c=>c.path==='api/export/scan-table');
 assert.ok(expCall,'Б91: экспорт задвоенных ушёл на сервер');
 const expBody=JSON.parse(expCall.opts.body);
 assert.ok(expBody.headers.includes('Совпадение'),'Б91: в Excel есть столбец совпадения');
 assert.ok(expBody.rows.length>=6,'Б91: строки пар попали в Excel');
 d.getElementById('btnDupOk').click();await tick();
 // Неактуальный товар: столбца продаж нет.
 d.getElementById('btnStaleProducts').click();await tick();
 const headTxt=[...d.querySelectorAll('#staleResults thead th')].map(th=>th.textContent).join('|');
 assert.ok(!/Продажи/.test(headTxt),'Б91: столбец продаж убран из неактуальных');
 assert.match(headTxt,/Месяцев без продаж/,'Б91: столбец месяцев на месте');
 assert.match(headTxt,/Неакт/,'Б91: столбец галочки на месте');
 txt=rowsText('staleResults').join(' ');
 assert.ok(txt.includes('Гвозди 100мм'),'Б91: неактуальный товар показан');
 // Живое обновление по input: 6 -> 11 мес.
 const sm=d.getElementById('staleMonths');sm.value='11';
 sm.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();
 txt=rowsText('staleResults').join(' ');
 assert.ok(!txt.includes('Гвозди 100мм'),'Б91: список переписался сразу при смене месяцев');
 sm.value='6';sm.dispatchEvent(new w.Event('input',{bubbles:true}));await tick();
 // Галочка «неактуальный» переживает перерисовку (отметка «+» сохранена).
 const chk=d.querySelector('#staleResults input[data-scan-mark="14"]');
 assert.ok(chk,'Б91: галочка у гвоздей есть');
 chk.checked=true;chk.dispatchEvent(new w.Event('change',{bubbles:true}));await tick(150);
 const chk2=d.querySelector('#staleResults input[data-scan-mark="14"]');
 d.getElementById('btnStaleOk').click();await tick();
 d.getElementById('btnStaleProducts').click();await tick();
 const chk3=d.querySelector('#staleResults input[data-scan-mark="14"]');
 assert.ok(chk3&&chk3.checked,'Б91: отметка «неактуальный» сохранилась после переоткрытия окна');
 // Экспорт неактуальных.
 fetchCalls.length=0;
 d.getElementById('btnStaleExport').click();await tick(150);
 const exp2=fetchCalls.find(c=>c.path==='api/export/scan-table');
 assert.ok(exp2,'Б91: экспорт неактуальных ушёл на сервер');
 assert.ok(!JSON.parse(exp2.opts.body).headers.join().includes('Продажи'),'Б91: в Excel неактуальных нет столбца продаж');
 console.log('BATCH-91: duplicates/stale fixes: OK');
}catch(e){console.error(e);process.exitCode=1;}finally{w.close();}})();
