const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Б95: старый сохранённый порог не должен сбрасывать новый дефолт 100%;
// вычисление крупных таблиц дробится на этапы, UI остаётся доступным и поиск отменяется при закрытии.
const dom=new JSDOM(fs.readFileSync('internal/server/web/index.html','utf8'),{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;w.scrollTo=()=>{};w.setInterval=()=>1;
w.localStorage.setItem('ostatki.dupThreshold.v1','85');
const monthlySales=Array(36).fill(1);
const winSource=fs.readFileSync('internal/desktop/open_windows.go','utf8');
for(const token of ['SetWinEventHook','eventSystemMoveSizeEnd','GetMessageW','Заказ — Вариант'])assert.ok(winSource.includes(token),`Б95: удержание окна после перетаскивания содержит ${token}`);
const items=Array.from({length:450},(_,i)=>({excelRow:i+1,sku:`SKU-${i}`,barcode:'123456789',name:`Товар контрольный ${i}`,warehouse:'Мир',closingStock:1,sumSalesLast12M:12,salesSegment:3,purchasePrice:2,retailPrice:4,monthlySales,autoOrderQty:0,finalOrderQty:0}));
const report={fileName:'Большая.xlsx',items,periods:[],params:{},warehouses:[],groups:[],suppliers:[]};
w.fetch=async path=>path==='api/properties'?{ok:true,json:async()=>({properties:{},etalonLoaded:false})}:{ok:true,json:async()=>({report})};
w.eval(fs.readFileSync('internal/server/web/app.js','utf8'));
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{try{
 await tick(100);
 d.getElementById('btnDuplicates').click();
 assert.equal(d.getElementById('dupThreshold').value,'100','Б95: при открытии порог изначально 100%');
 await tick(35);
 assert.ok(d.querySelector('#dupResults .scan-building'),'Б95: пока ищет, видно состояние построения');
 assert.match(d.getElementById('dupCount').textContent,/Сравнение кандидатов|Сортировка найденных пар|Подготовка/,'Б95: виден этап и прогресс долгого поиска');
 d.getElementById('btnCloseDup').click();
 await tick(80);
 assert.ok(d.getElementById('dupModal').classList.contains('hidden'),'Б95: окно закрывается, фоновый поиск отменяется');
 assert.equal(d.getElementById('btnStaleProducts').disabled,false,'Б95: UI продолжает отвечать после остановки поиска');
 console.log('BATCH-95: default 100%, cooperative search progress, responsive close/cancel: OK');
}catch(e){console.error(e);process.exitCode=1;}finally{w.close();}})();
