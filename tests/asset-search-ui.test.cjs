const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const puppeteer=require('puppeteer');

test('asset typing debounce, response ordering, counts, empty state, clear and filters',async()=>{
 const browser=await puppeteer.launch({headless:true,pipe:true});
 try{
  const page=await browser.newPage();
  await page.setRequestInterception(true);page.on('request',request=>request.abort());
  await page.setContent(fs.readFileSync('public/assets.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,''));
  await page.addScriptTag({content:fs.readFileSync('public/js/assets.js','utf8')});
  await page.evaluate(()=>{
    window.requests=[];window.pending=[];window.alerts=[];
    showAlert=(...args)=>alerts.push(args);
    window.fetch=url=>{requests.push(url);return new Promise(resolve=>pending.push(resolve));};
    window.respond=(index,name)=>pending[index]({ok:true,json:async()=>name?[{id:index+1,asset_id:'PRIMA-2026-000239',asset_name:name,status:'Available'}]:[]});
    $('categoryFilter').innerHTML='<option value="">All</option><option value="1">Computers</option>';
    $('locationFilter').innerHTML='<option value="">All</option><option value="1">IT Room</option><option value="none">No Location</option>';
    setupSearch();
  });
  assert.equal(await page.$eval('#searchInput',e=>e.placeholder),'Search all asset details, including notes...');
  await page.evaluate(()=>{window.first=loadAssets();$('searchInput').value=' Lenovo  ';$('searchInput').dispatchEvent(new Event('input'));});
  // A previous request finishes during the 300 ms debounce window.
  await page.evaluate(async()=>{respond(0,'stale');await first;});
  assert.doesNotMatch(await page.$eval('#assetTableBody',e=>e.textContent),/stale/);
  await page.$eval('#searchInput',e=>{e.value=' Lenovo   T520 ';e.dispatchEvent(new Event('input'));});
  assert.equal(await page.evaluate(()=>requests.length),1);
  await page.waitForFunction(()=>requests.length===2);
  assert.equal(await page.evaluate(()=>new URL(requests[1],'http://test').searchParams.get('search')),'Lenovo T520');
  await page.evaluate(()=>respond(1,'Laptop'));
  await page.waitForFunction(()=>document.getElementById('assetCount').textContent==='1 asset');
  assert.match(await page.$eval('#assetTableBody',e=>e.textContent),/Laptop/);
  assert.equal(await page.evaluate(()=>selectedIds().length),0);
  // In-flight JSON from an older request must not overwrite a newer filter result.
  await page.evaluate(()=>{
    window.second=loadAssets();
    pending[2]({ok:true,json:()=>new Promise(resolve=>window.slowJson=resolve)});
  });
  await page.select('#statusFilter','Assigned');
  await page.waitForFunction(()=>requests.length===4);
  await page.evaluate(()=>respond(3,'Current'));
  await page.waitForFunction(()=>document.getElementById('assetTableBody').textContent.includes('Current'));
  await page.evaluate(async()=>{slowJson([{id:1,asset_name:'obsolete',status:'Available'}]);await second;});
  assert.doesNotMatch(await page.$eval('#assetTableBody',e=>e.textContent),/obsolete/);
  // Clear/filter changes cancel any queued typing request.
  await page.$eval('#searchInput',e=>{e.value='battery';e.dispatchEvent(new Event('input'));});
  await page.select('#categoryFilter','1');
  await page.waitForFunction(()=>requests.length===5);
  await page.evaluate(()=>respond(4,null));
  await page.waitForFunction(()=>document.getElementById('assetCount').textContent==='0 assets');
  assert.match(await page.$eval('#assetTableBody',e=>e.textContent),/No matching assets found/);
  await page.select('#locationFilter','none');
  await page.waitForFunction(()=>requests.length===6);
  const params=await page.evaluate(()=>Object.fromEntries(new URL(requests[5],'http://test').searchParams));
  assert.deepEqual(params,{search:'battery',status:'Assigned',category_id:'1',location_id:'none'});
  await page.evaluate(()=>respond(5,null));
  await page.$eval('#searchInput',e=>{e.value='queued';e.dispatchEvent(new Event('input'));});
  await page.click('#clearFiltersBtn');
  await page.waitForFunction(()=>requests.length===7);
  assert.equal(await page.evaluate(()=>requests[6]),'/api/assets?');
  await page.evaluate(()=>respond(6,'All assets'));
  await page.waitForFunction(()=>!document.getElementById('clearFiltersBtn').disabled);
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(await page.evaluate(()=>requests.length),7);
  assert.equal(await page.evaluate(()=>alerts.length),0);
  await page.evaluate(()=>{
    window.oldError=loadAssets();
    pending[7]({ok:false,json:()=>new Promise(resolve=>window.slowError=resolve)});
  });
  await page.click('#clearFiltersBtn');
  await page.waitForFunction(()=>requests.length===9);
  await page.evaluate(async()=>{respond(8,'Latest');slowError({message:'Obsolete failure'});await oldError;});
  await page.waitForFunction(()=>document.getElementById('assetTableBody').textContent.includes('Latest'));
  assert.equal(await page.evaluate(()=>alerts.length),0);
 }finally{await browser.close();}
});
