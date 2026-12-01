const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const express=require('express');
const puppeteer=require('puppeteer');

test('rendered dashboard: charts, totals, filters, themes, responsive grids, refresh and empty inventory',async()=>{
 const app=express();let empty=false,fail=false,release,summaryCalls=0,analyticsCalls=0;
 const rows=[{id:1,name:'Laptops',count:5},{id:2,name:'Monitors',count:3},{id:null,name:'Uncategorized',count:1}];
 app.get('/api/auth/me',(req,res)=>res.json({id:1,full_name:'Isolated Test Admin',role:'Admin'}));
 app.get('/api/dashboard/summary',async(req,res)=>{summaryCalls++;if(release)await new Promise(resolve=>release.resolve=resolve);if(fail)return res.status(500).json({});res.json({total_assets:empty?0:15,available:empty?0:9,assigned:empty?0:3,for_repair:empty?0:2,for_disposal:empty?0:1,available_categories:empty?[]:rows});});
 app.get('/api/dashboard/analytics',(req,res)=>{analyticsCalls++;const data=empty?[]:[{label:'Available',value:9}];res.json({ok:true,summary:{inventory_value:15000},status:data,category:data,department:data,location:data,repairTrend:data,repairCost:data});});
 app.get('/api/asset-categories',(req,res)=>res.json(rows.filter(r=>r.id)));
 app.get('/api/version',require('../services/app-version').versionHandler);
 app.use('/api',(req,res)=>res.json([]));
 app.get('/dashboard',(req,res)=>res.sendFile(require('node:path').resolve('public/dashboard.html')));
 app.get('/assets',(req,res)=>res.sendFile(require('node:path').resolve('public/assets.html')));
 app.use(express.static('public'));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const browser=await puppeteer.launch({headless:true,pipe:true});
 try{
  const page=await browser.newPage();await page.setViewport({width:1680,height:1100});
  await page.setRequestInterception(true);page.on('request',req=>{
   if(req.url().includes('bootstrap-icons@')){
    const font=req.url().includes('.woff');
    const file='tmp/dashboard-'+(font?'bootstrap-icons.woff2':'bootstrap-icons.min.css');
    if(fs.existsSync(file))return req.respond({headers:{'Access-Control-Allow-Origin':'*'},contentType:font?'font/woff2':'text/css',body:fs.readFileSync(file)});
    return req.continue();
   }
   if(req.url().includes('chart.js@')&&fs.existsSync('tmp/dashboard-chart-test.js'))return req.respond({contentType:'application/javascript',body:fs.readFileSync('tmp/dashboard-chart-test.js')});
   if(req.url().startsWith('http://127.0.0.1:'))return req.continue();
   if(req.url().includes('chart.js@'))return req.continue();
   req.abort();
  });
  const base=`http://127.0.0.1:${server.address().port}`;
  await page.goto(base+'/dashboard',{waitUntil:'networkidle0'});
  await page.waitForFunction(()=>document.getElementById('availableAssets').textContent==='9');
  assert.equal(summaryCalls,1);assert.equal(analyticsCalls,1);
  assert.notEqual(await page.$eval('.summary-icon',e=>getComputedStyle(e,'::before').content),'none');
  assert.equal(await page.$$eval('.dashboard-summary .summary-card',els=>els.length),5);
  assert.deepEqual(await page.$$eval('[data-category-count]',els=>els.map(e=>Number(e.textContent))),[5,3,1]);
  assert.equal(await page.evaluate(()=>Object.keys(Chart.instances).length),6);
  const cols=selector=>page.$eval(selector,e=>getComputedStyle(e).gridTemplateColumns.split(' ').length);
  assert.equal(await cols('.dashboard-summary'),5);assert.equal(await cols('#availableCategoryGrid'),6);
  const bg=()=>page.$eval('#availableAssetsPanel',e=>getComputedStyle(e).backgroundColor);
  const dark=await bg();
  await page.screenshot({path:'tmp/dashboard-dark.png',fullPage:true});
  await page.evaluate(()=>{localStorage.setItem('prima_theme','light');});await page.reload({waitUntil:'networkidle0'});
  assert.notEqual(await bg(),dark);
  for(const [width,columns] of [[1400,4],[1100,3],[700,2],[350,1]]){
   await page.setViewport({width,height:1000});assert.equal(await cols('#availableCategoryGrid'),columns);
  }
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'tmp/dashboard-mobile.png',fullPage:true});
  await page.setViewport({width:1400,height:1000});
  release={};const before=summaryCalls;
  await page.click('#refreshAnalyticsBtn');await page.waitForFunction(()=>document.getElementById('refreshAnalyticsBtn').disabled);
  await page.evaluate(()=>{PrimaDashboard.refresh();window.dispatchEvent(new Event('focus'));});
  assert.equal(summaryCalls,before+1);
  assert.equal(await page.$eval('#refreshAnalyticsBtn .bi',e=>getComputedStyle(e).animationName),'dashboard-spin');
  release.resolve();release=null;await page.waitForFunction(()=>!document.getElementById('refreshAnalyticsBtn').disabled);
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  empty=true;await page.evaluate(()=>PrimaDashboard.refresh());
  assert.equal(await page.$eval('#availableAssets',e=>e.textContent),'0');
  assert.equal(await page.$eval('#availableCategoryEmpty',e=>e.hidden),false);
  assert.equal(await page.$$('.available-category-card').then(e=>e.length),0);
  empty=false;await page.evaluate(()=>PrimaDashboard.refresh());
  fail=true;await page.evaluate(()=>PrimaDashboard.refresh());
  assert.equal(await page.$eval('#dashboardSummaryAlert',e=>e.hidden),false);
  assert.equal(await page.$eval('#availableAssets',e=>e.textContent),'9');
  fail=false;
  await Promise.all([page.waitForNavigation({waitUntil:'networkidle0'}),page.click('.available-category-card:last-child')]);
  await page.waitForFunction(()=>document.getElementById('categoryFilter').value==='none');
  assert.equal(await page.$eval('#statusFilter',e=>e.value),'Available');
  assert.equal(await page.evaluate(()=>selectedIds().length),0);
  await page.goto(base+'/assets?status=Available&category_id=1',{waitUntil:'networkidle0'});
  assert.equal(await page.$eval('#categoryFilter',e=>e.value),'1');
  assert.equal(await page.$eval('#statusFilter',e=>e.value),'Available');
  for(const status of ['repair','For Disposal','Assigned']){
   await page.goto(base+'/assets?status='+encodeURIComponent(status),{waitUntil:'networkidle0'});
   assert.equal(await page.$eval('#statusFilter',e=>e.value),status);
  }
  fail=true;await page.goto(base+'/dashboard',{waitUntil:'networkidle0'});
  assert.equal(await page.$eval('#dashboardSummaryAlert',e=>e.hidden),false);
  assert.equal(await page.$$('.category-skeleton').then(els=>els.length),0);
  fail=false;await page.evaluate(()=>PrimaDashboard.refresh());
  assert.equal(await page.$eval('#availableAssets',e=>e.textContent),'9');
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
