const {JSDOM}=require('jsdom');
const fs=require('node:fs'),assert=require('node:assert/strict');
// Stress regression: selecting almost all distinct names used to run Array.includes
// once per row (quadratic). Filtering 30k rows must use cached Set membership and
// leave the UI update comfortably below a few seconds.
const html=fs.readFileSync('internal/server/web/index.html','utf8');
const app=fs.readFileSync('internal/server/web/app.js','utf8');
assert.match(app,/function excelFilterSet\(key, values\)[\s\S]*?new Set\(values\)/,'filter values are indexed once');
assert.match(app,/excelFilterSet\(key, values\)\.has\(excelValue\(it, key\)\)/,'row filtering uses constant-time membership');
const count=30000;
const dom=new JSDOM(html,{url:'http://app.test',runScripts:'outside-only',pretendToBeVisual:true});
const w=dom.window,d=w.document;w.scrollTo=()=>{};w.setInterval=()=>1;
const items=Array.from({length:count},(_,i)=>({
  excelRow:i+1,sku:`SKU-${i}`,name:`Товар ${String(i).padStart(5,'0')}`,
  warehouse:'Мир',group:'Группа',supplier:'Поставщик',unit:'шт',salesSegment:1,
  sumSalesLast12M:1,closingStock:1,finalOrderQty:0,orderCost:0,purchasePrice:1,
  retailPrice:2,manualOverride:null,outlierMonths:0,isOverstock:false,monthlySales:[],
}));
const report={fileName:'perf.xlsx',items,periods:[],params:{},totalItems:count,
  warehouses:[{warehouse:'Мир',totalOrderCost:0,orderItems:0,totalItems:count}],
  groups:[{group:'Группа'}],suppliers:[{supplier:'Поставщик',warehouse:'Мир',totalOrderCost:0,orderItems:0}],
};
w.fetch=async path=>path==='api/properties'
  ?{ok:true,json:async()=>({properties:{},etalonLoaded:false})}
  :{ok:true,json:async()=>({report})};
w.eval(app);
const waitFor=async predicate=>{
  const deadline=Date.now()+10000;
  while(Date.now()<deadline){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,20));}
  throw new Error('initial report did not finish loading');
};
(async()=>{try{
  await waitFor(()=>d.getElementById('cntTabTable').textContent===String(count));
  d.querySelector('[data-filter-col="name"]').click();
  const search=d.getElementById('efSearchInput');
  search.value=`Товар ${String(count-1).padStart(5,'0')}`;
  search.dispatchEvent(new w.Event('input',{bubbles:true}));
  const selectAll=d.getElementById('efSelectAllChk');
  selectAll.checked=false;
  selectAll.dispatchEvent(new w.Event('change',{bubbles:true}));
  search.value='';
  search.dispatchEvent(new w.Event('input',{bubbles:true}));
  const started=w.performance.now();
  d.getElementById('efBtnOk').click();
  const elapsed=w.performance.now()-started;
  assert.ok(elapsed<3000,`applying a 29,999-value filter took ${elapsed.toFixed(0)} ms`);
  assert.equal(d.getElementById('cntTabTable').textContent,String(count-1));
  console.log(`FILTER PERFORMANCE: ${count.toLocaleString()} rows, broad filter applied in ${elapsed.toFixed(0)} ms`);
}catch(error){console.error(error);process.exitCode=1;}finally{w.close();}})();
