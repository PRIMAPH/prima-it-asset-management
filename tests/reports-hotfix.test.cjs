const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const puppeteer=require('puppeteer');
const XLSX=require('xlsx');
const {registerExcelExportRoutes,definitions}=require('../services/excel-export');
const {versionInfo}=require('../services/app-version');

test('actual Reports modal recovers missing markup, downloads both workbooks and preserves exports after alerts',async()=>{
  const records={assets:[{asset_name:'Existing test laptop',category:'Laptop',serial_number:'000123',barcode:'001234',purchase_cost:'1200.50',condition_status:'Good',location:'IT Room'}],employees:[{employee_id:'000007',full_name:'Existing test employee',department:'IT',status:'inactive'}]};
  const audits=[];
  const pool={async query(sql,values){
    if(sql.includes('information_schema'))return [[]];
    if(sql.startsWith('INSERT INTO audit_logs')){audits.push(values);return [{}];}
    assert.match(sql,/^SELECT/,'Only fixture reads and in-memory audits are permitted');
    const rows=sql.includes('FROM assets')?records.assets:records.employees;
    return sql.includes('COUNT(*)')?[[{total:rows.length}]]:[rows];
  }};
  const app=express();
  app.use((req,res,next)=>{req.session={user:{id:42,role:'admin'}};next();});
  app.get('/api/auth/me',(req,res)=>res.json({id:42,role:'admin',full_name:'Test administrator'}));
  app.get('/api/version',(req,res)=>res.json(versionInfo()));
  app.get('/api/settings/report-email',(req,res)=>res.json({settings:{enabled:true,recipients:'test@example.com',next_run_at:'2026-12-01T08:00:00',last_error:'Persistent test health indicator'}}));
  app.get(['/api/asset-categories','/api/locations','/api/users'],(req,res)=>res.json([]));
  registerExcelExportRoutes(app,{pool,requireAdmin(req,res,next){next();}});
  app.get('/settings',(req,res)=>{
    let html=fs.readFileSync('public/settings.html','utf8');
    if(req.query.missing)html=html.replace(/<section id="excelDataExport"[\s\S]*?<\/section>/,'');
    res.type('html').send(html);
  });
  app.use(express.static(path.resolve('public')));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const downloadDir=fs.mkdtempSync(path.resolve('tmp/reports-downloads-'));
  let browser;
  try {
    browser=await puppeteer.launch({headless:true,pipe:true});
    const page=await browser.newPage();
    await page.setViewport({width:1366,height:900});
    await page.setRequestInterception(true);
    page.on('request',request=>request.url().startsWith(base)||request.url().startsWith('data:')?request.continue():request.abort());
    const session=await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloadDir});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    async function assertVisible(){
      assert.equal(await page.$eval('#excelDataExport',el=>{
        const r=el.getBoundingClientRect(),body=el.closest('.modal-body').getBoundingClientRect();
        return r.height>0&&r.top>=body.top&&r.bottom<=body.bottom&&getComputedStyle(el).visibility!=='hidden';
      }),true);
      assert.equal(await page.$$eval('[data-excel-export]',els=>els.length),2);
      assert.equal(await page.$eval('#reportEmailSettingsModal',el=>el.classList.contains('show')),true);
    }
    for(const missing of [false,true]){
      await page.goto(base+'/settings'+(missing?'?missing=1':''),{waitUntil:'networkidle0'});
      await page.click('#openReportEmailSettingsBtn');
      await page.waitForSelector('#reportEmailSettingsModal.show');
      await page.waitForFunction(()=>!document.querySelector('[data-excel-export]')?.disabled);
      await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished)));
      await assertVisible();
      for(const type of ['assets','employees']){
        const responsePromise=page.waitForResponse(r=>r.url()===base+'/api/exports/'+type);
        await page.click('[data-excel-export="'+type+'"]');
        const response=await responsePromise;
        assert.equal(response.status(),200);
        const filename=/filename="([^"]+)"/.exec(response.headers()['content-disposition'])[1];
        const file=path.join(downloadDir,filename);
        for(let i=0;i<50&&!fs.existsSync(file);i++)await new Promise(resolve=>setTimeout(resolve,100));
        assert.ok(fs.existsSync(file),'Browser saved '+filename);
        const workbook=XLSX.read(fs.readFileSync(file),{type:'buffer'});
        assert.deepEqual(workbook.SheetNames,[definitions[type].sheet]);
        const rows=XLSX.utils.sheet_to_json(workbook.Sheets[definitions[type].sheet],{header:1,defval:null});
        assert.deepEqual(rows[0],definitions[type].headers);
        assert.deepEqual(rows[1],definitions[type].fields.map(field=>records[type][0][field]==null?null:field==='purchase_cost'?Number(records[type][0][field]):records[type][0][field]));
        fs.unlinkSync(file);
        await page.waitForSelector('#excelExportMessage .alert-success');
        assert.equal(await page.$eval('#excelExportMessage .alert',el=>el.classList.contains('prima-alert')),false,'Global observer must not own Reports notifications');
        if(type==='employees')await page.click('#excelExportMessage .btn-close');
        await page.waitForFunction(()=>!document.querySelector('#excelExportMessage .alert'),{timeout:6000});
        await assertVisible();
      }
      // Cleanup must refuse structural containers even if called incorrectly.
      await page.evaluate(()=>PRIMAReportNotification.show(document.getElementById('excelDataExport'),'','success'));
      await assertVisible();
      await page.evaluate(()=>PRIMAReportNotification.show(document.getElementById('reportEmailAlert'),'Persistent test warning','warning'));
      await new Promise(resolve=>setTimeout(resolve,5600));
      assert.ok(await page.$('#reportEmailAlert .alert-warning'),'Global observer must not expire persistent warnings');
      assert.equal(await page.$eval('#reportEmailLastError',el=>el.textContent),'Persistent test health indicator');
      await page.click('#reportEmailAlert .btn-close');
      await page.waitForFunction(()=>!document.querySelector('#reportEmailAlert .alert'));
      for(const theme of ['light','dark']){
        await page.evaluate(theme=>document.documentElement.setAttribute('data-bs-theme',theme),theme);
        await assertVisible();
      }
      await page.screenshot({path:'tmp/reports-v1.1.1'+(missing?'-recovered':'')+'.png'});
      await page.click('#reportEmailSettingsModal .modal-header .btn-close');
      await page.waitForFunction(()=>!document.querySelector('#reportEmailSettingsModal.show'));
    }
    assert.equal(audits.length,4);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();await new Promise(resolve=>server.close(resolve));
    for(const file of fs.readdirSync(downloadDir))fs.unlinkSync(path.join(downloadDir,file));
    fs.rmdirSync(downloadDir);
  }
});
