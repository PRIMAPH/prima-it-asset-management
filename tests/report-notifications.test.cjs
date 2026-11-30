const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const puppeteer=require('puppeteer');

test('Reports notification timers, collapse, replacement, manual dismissal and reduced motion',async()=>{
  const browser=await puppeteer.launch({headless:true,pipe:true});
  try {
    const page=await browser.newPage();
    await page.setContent('<div id="reportEmailSettingsModal"><div id="excelExportMessage"></div><div id="reportEmailAlert"></div><p id="next">Scheduled delivery: tomorrow</p><p id="health">Healthy</p></div>');
    for(const p of ['public/vendor/bootstrap/bootstrap.min.css','public/css/settings.css'])await page.addStyleTag({content:fs.readFileSync(p,'utf8')});
    await page.evaluate(()=>{
      window.jobs=new Map();window.sequence=0;
      window.setTimeout=(fn,delay)=>{const id=++sequence;jobs.set(id,{fn,delay});return id;};
      window.clearTimeout=id=>jobs.delete(id);
      window.fire=()=>{const [id,job]=jobs.entries().next().value;jobs.delete(id);job.fn();};
    });
    await page.addScriptTag({content:fs.readFileSync('public/js/report-notifications.js','utf8')});
    const original=await page.$eval('#next',el=>el.getBoundingClientRect().top);
    await page.evaluate(()=>PRIMAReportNotification.show(document.getElementById('excelExportMessage'),'Export complete','success'));
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[3000]);
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished)));
    assert.ok(await page.$eval('#next',el=>el.getBoundingClientRect().top)>original);
    await page.evaluate(()=>fire());
    assert.equal(await page.$eval('#excelExportMessage',el=>el.getAnimations()[0].effect.getTiming().duration),300);
    await page.waitForFunction(()=>!document.querySelector('#excelExportMessage .alert'));
    assert.equal(await page.$eval('#excelExportMessage',el=>el.getBoundingClientRect().height),0);
    assert.equal(await page.$eval('#next',el=>el.getBoundingClientRect().top),original);
    assert.equal(await page.evaluate(()=>jobs.size),0);
    await page.evaluate(()=>{
      PRIMAReportNotification.show(document.getElementById('excelExportMessage'),'First','success');
      PRIMAReportNotification.show(document.getElementById('reportEmailAlert'),'Save failed','danger');
    });
    assert.equal(await page.$$eval('.alert',els=>els.length),1);
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[5000]);
    // Replace a message during its exit animation; its old completion cannot remove the replacement.
    await page.evaluate(()=>{
      fire();
      PRIMAReportNotification.show(document.getElementById('reportEmailAlert'),'Saved','success');
    });
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished)));
    assert.equal(await page.$eval('#reportEmailAlert',el=>el.textContent),'Saved');
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[3000]);
    await page.click('#reportEmailAlert .btn-close');
    assert.equal(await page.evaluate(()=>jobs.size),0);
    await page.waitForFunction(()=>!document.querySelector('#reportEmailAlert .alert'));
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    await page.evaluate(()=>{
      PRIMAReportNotification.show(document.getElementById('reportEmailAlert'),'Check delivery configuration','warning');
      PRIMAReportNotification.show(document.getElementById('excelExportMessage'),'Export failed','danger');
    });
    assert.equal(await page.$eval('#excelExportMessage .alert',el=>getComputedStyle(el).animationName),'none');
    await page.evaluate(()=>fire());
    assert.equal(await page.$('#excelExportMessage .alert'),null);
    assert.ok(await page.$('#reportEmailAlert .alert-warning'));
    assert.equal(await page.$eval('#next',el=>el.textContent),'Scheduled delivery: tomorrow');
    assert.equal(await page.$eval('#health',el=>el.textContent),'Healthy');
    assert.equal(await page.evaluate(()=>jobs.size),0);
    await page.evaluate(()=>{
      PRIMAReportNotification.show(document.getElementById('excelExportMessage'),'Complete','success');
      document.getElementById('reportEmailSettingsModal').dispatchEvent(new Event('hidden.bs.modal'));
    });
    assert.equal(await page.evaluate(()=>jobs.size),0);
    assert.ok(await page.$('#reportEmailAlert .alert-warning'));
  } finally {await browser.close();}
});

test('Save settings and send-now share temporary alerts without closing Reports or clearing health',async()=>{
  const browser=await puppeteer.launch({headless:true,pipe:true});
  try {
    const page=await browser.newPage();
    await page.setContent(fs.readFileSync('public/settings.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*>/gi,''));
    await page.evaluate(()=>{
      const modal=document.getElementById('reportEmailSettingsModal');modal.classList.add('show');
      window.jobs=new Map();window.sequence=0;window.failSave=false;window.sent=0;
      window.setTimeout=(fn,delay)=>{const id=++sequence;jobs.set(id,{fn,delay});return id;};
      window.clearTimeout=id=>jobs.delete(id);
      window.fetch=async(url,options={})=>{
        const settings={recipients:'test@example.com',enabled:true,next_run_at:'2026-12-01T08:00:00',last_error:'Persistent delivery warning'};
        if(url==='/api/auth/me')return {ok:true,json:async()=>({role:'admin'})};
        if(url.endsWith('send-now')){sent++;return {ok:true,json:async()=>({message:'Sent successfully'})};}
        if(url==='/api/settings/report-email')return {ok:!(failSave&&options.method==='PUT'),json:async()=>({settings,message:failSave?'Save failed':'Saved successfully'})};
        return {ok:true,json:async()=>[]};
      };
    });
    for(const file of ['report-notifications','settings'])await page.addScriptTag({content:fs.readFileSync('public/js/'+file+'.js','utf8')});
    await page.evaluate(()=>document.dispatchEvent(new Event('DOMContentLoaded')));
    await page.evaluate(()=>document.getElementById('reportEmailSettingsModal').dispatchEvent(new Event('show.bs.modal')));
    await page.waitForFunction(()=>document.getElementById('reportEmailRecipients').value==='test@example.com');
    await page.evaluate(()=>document.getElementById('reportEmailSettingsForm').dispatchEvent(new Event('submit',{cancelable:true})));
    await page.waitForSelector('#reportEmailAlert .alert-success');
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[3000]);
    await page.evaluate(()=>document.getElementById('sendReportNowBtn').click());
    await page.waitForFunction(()=>document.getElementById('reportEmailAlert').textContent==='Sent successfully');
    assert.equal(await page.evaluate(()=>sent),1);
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[3000]);
    await page.evaluate(()=>{failSave=true;document.getElementById('reportEmailSettingsForm').dispatchEvent(new Event('submit',{cancelable:true}));});
    await page.waitForSelector('#reportEmailAlert .alert-danger');
    assert.deepEqual(await page.evaluate(()=>[...jobs.values()].map(j=>j.delay)),[5000]);
    assert.equal(await page.$eval('#reportEmailLastError',el=>el.textContent),'Persistent delivery warning');
    assert.match(await page.$eval('#reportEmailStatusBadge',el=>el.textContent),/active/);
    assert.equal(await page.$eval('#reportEmailSettingsModal',el=>el.classList.contains('show')),true);
  } finally {await browser.close();}
});
