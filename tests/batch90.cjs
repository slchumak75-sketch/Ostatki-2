const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Б90: кнопки «Задвоенный товар» (пары на одном складе; точное совпадение —
// «ОК», похожее название — % выше порога; только продажи за 12 мес.) и
// «Неактуальный товар» (не продавался X мес.; новый и с выросшим остатком — нет).
const dom=new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'),{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;
w.scrollTo=()=>{};w.setInterval=()=>1;
const periods=Array.from({length:12},(_,i)=>({label:`2026-${String(i+1).padStart(2,'0')}`}));
const mk=(excelRow,sku,barcode,name,warehouse,sum12,closingStock,monthlySales)=>({excelRow,sku,barcode,name,warehouse,group:'Группа',supplier:'Поставщик',closingStock,sumSalesLast12M:sum12,salesSegment:3,purchasePrice:2,monthlySales,autoOrderQty:0,finalOrderQty:0,manualOverride:null});
const quiet=Array(12).fill(0);
const items=[
 mk(8,'001','111','Краска белая 1л','Мир',10,5,[1,1,1,1,1,1,1,1,1,1,1,1]),
 mk(9,'001','111','Краска белая 1л','Мир',6,3,[1,1,1,1,1,1,0,0,0,0,0,0]),       // тот же штрихкод+артикул+название — «ОК»
 mk(10,'','','Краска белая глянцевая 1л','Мир',4,2,[0,1,1,1,1,1,1,1,1,1,1,1]),       // без ключей: похожая пара к 11 по названию
 mk(11,'','','Краска белая матовая 1л','Мир',3,7,[1,0,1,0,1,0,1,0,1,0,1,0]), // похожее название
 mk(12,'001','555','Краска белая 1л','Мир',0,9,quiet),                              // без продаж 12 мес — не участвует
 mk(13,'001','666','Краска белая 1л','Кореличи',8,4,[1,1,1,1,1,1,1,1,1,1,1,1]),     // другой склад — не пара
 mk(14,'007','777','Гвозди 100мм','Мир',12,40,[5,5,0,0,0,0,0,0,0,0,0,0]),           // неактуальный: молчит 10 мес
 mk(15,'008','888','Шурупы 50мм','Мир',0,25,quiet),                                 // новый: ни разу не продавался
 mk(16,'009','999','Клей ПВА','Мир',20,8,[1,1,1,1,1,1,1,1,1,1,1,2]),               // продаётся сейчас
];
const report={fileName:'Т.xlsx',items,periods,params:{},warehouses:[],groups:[],suppliers:[]};
w.fetch=async(path)=>{
 if(path==='api/properties')return {ok:true,json:async()=>({properties:{},etalonLoaded:false})};
 return {ok:true,json:async()=>({report})};
};
w.eval(fs.readFileSync('internal/server/web/app.js','utf8'));
const tick=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const rowsText=(id)=>[...d.querySelectorAll(`#${id} tr`)].map(tr=>tr.textContent);
(async()=>{try{
 await tick();
 // Кнопки стоят рядом с «Конфигурация».
 assert.equal(d.getElementById('btnConfigurePanel').nextElementSibling.id,'btnDuplicates','Б90: «Задвоенный товар» рядом с «Конфигурация»');
 assert.equal(d.getElementById('btnDuplicates').nextElementSibling.id,'btnStaleProducts','Б90: «Неактуальный товар» следом');
 // Задвоенный товар.
 d.getElementById('btnDuplicates').click();await tick();
 assert.ok(!d.getElementById('dupModal').classList.contains('hidden'),'Б90: окно задвоенного товара открыто');
 let txt=rowsText('dupResults').join(' ');
 assert.match(txt,/ОК/,'Б90: точные совпадения помечены ОК');
 assert.ok(txt.includes('001')&&txt.includes('111'),'Б90: пары по артикулу/штрихкоду показаны');
 assert.ok(!txt.includes('555'),'Б90: товар без продаж за 12 мес. не участвует (штрихкод 555)');
 assert.ok(!txt.includes('666'),'Б90: другой склад не пара (штрихкод 666)');
 // Снижаем порог — появляется похожая пара с процентами.
 d.getElementById('dupThreshold').value='60';
 d.getElementById('dupThreshold').dispatchEvent(new w.Event('change',{bubbles:true}));await tick();
 txt=rowsText('dupResults').join(' ');
 assert.match(txt,/матовая/,'Б90: похожая пара видна при низком пороге');
 assert.match(txt,/\d+%/, 'Б90: для похожих названий — процент совпадения');
 assert.match(d.getElementById('dupCount').textContent,/Найдено пар/);
 d.getElementById('btnDupOk').click();await tick();
 // Неактуальный товар.
 d.getElementById('btnStaleProducts').click();await tick();
 assert.ok(!d.getElementById('staleModal').classList.contains('hidden'),'Б90: окно неактуального товара открыто');
 txt=rowsText('staleResults').join(' ');
 assert.ok(txt.includes('Гвозди 100мм'),'Б90: молчащий 10 мес. товар показан');
 assert.ok(txt.includes('10'),'Б90: видно число месяцев без продаж');
 assert.ok(!txt.includes('Шурупы 50мм'),'Б90: новый товар (ни разу не продавался) не показывается');
 assert.ok(!txt.includes('Клей ПВА'),'Б90: продающийся товар не показывается');
 // Порог жёстче: 10 -> 11 мес. — гвозди выпадают.
 d.getElementById('staleMonths').value='11';
 d.getElementById('staleMonths').dispatchEvent(new w.Event('change',{bubbles:true}));await tick();
 txt=rowsText('staleResults').join(' ');
 assert.ok(!txt.includes('Гвозди 100мм'),'Б90: при пороге 11 мес. список пустеет');
 console.log('BATCH-90: duplicates + stale products: OK');
}catch(e){console.error(e);process.exitCode=1;}finally{w.close();}})();
