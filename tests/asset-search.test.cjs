// Executes the generated SELECT in an isolated SQLite database with MySQL
// formatting-function adapters; never opens a live MySQL connection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {DatabaseSync}=require('node:sqlite');

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.function('CONCAT_WS',{varargs:true},(separator,...values)=>values.filter(v=>v!==null).join(separator));
  db.function('FORMAT',(value,places)=>value===null?null:Number(value).toLocaleString('en-US',{minimumFractionDigits:places,maximumFractionDigits:places}));
  db.function('DATE_FORMAT',(value,format)=>{
    if(!value)return null;
    const [year,month,day]=value.split('-');
    if(format==='%m/%d/%Y')return `${month}/${day}/${year}`;
    if(format==='%d/%m/%Y')return `${day}/${month}/${year}`;
    return new Date(value+'T00:00:00Z').toLocaleString('en-US',{month:format.includes('%b')?'short':'long',day:'numeric',year:'numeric',timeZone:'UTC'});
  });
  db.exec(`CREATE TABLE assets(id INTEGER PRIMARY KEY,asset_id TEXT,asset_name TEXT,category_id INTEGER,brand TEXT,model TEXT,serial_number TEXT,barcode TEXT,purchase_date TEXT,purchase_cost TEXT,warranty_expiry TEXT,condition_status TEXT,status TEXT,location_id INTEGER,notes TEXT,created_at TEXT);
    CREATE TABLE asset_categories(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE locations(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE departments(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE employees(id INTEGER PRIMARY KEY,full_name TEXT,employee_id TEXT,department_id INTEGER,position_title TEXT);
    CREATE TABLE asset_assignments(id INTEGER PRIMARY KEY,asset_id INTEGER,employee_id INTEGER,returned_at TEXT,assigned_at TEXT);
    INSERT INTO asset_categories VALUES(1,'Portable Computers');INSERT INTO locations VALUES(1,'North Warehouse');
    INSERT INTO departments VALUES(1,'Accounting');
    INSERT INTO employees VALUES(1,'Jane Santos','EMP-0007',1,'Senior Analyst'),(2,'Former Custodian','OLD-EMP',1,'Former Position');
    INSERT INTO assets VALUES(1,'PRIMA-2026-000239','Travel Workstation',1,'Lenovo','T520','SN-00123','000456','2026-11-23','12345.50','2029-12-15','Fair','Assigned',1,NULL,'2026-01-01');
    INSERT INTO assets(id,asset_id,asset_name,status) VALUES(2,'PRIMA-2026-000240','Spare monitor','Available');
    INSERT INTO asset_assignments VALUES(1,1,2,NULL,'2026-01-01'),(2,1,1,NULL,'2026-02-01'),(3,1,2,'2026-04-01','2026-03-01');`);
  db.prepare('UPDATE assets SET notes=? WHERE id=1').run('Long notes '.repeat(4000)+'Battery swollen; charger missing. 50% discount! Code A_B.');
  let handler;const calls=[];
  const source=fs.readFileSync('server.js','utf8');
  vm.runInNewContext(source.slice(source.indexOf("app.get('/api/assets',"),source.indexOf("app.get('/api/assets/next-id',")),{
    app:{get(path,auth,fn){handler=fn;}},requireLogin(){},pool:{async query(sql,params){calls.push({sql,params:Array.from(params)});return [db.prepare(sql).all(...params).map(row=>({...row}))];}}
  });
  return {db,calls,async get(query={}){let status=200,result;await handler({query},{status(code){status=code;return this;},json(value){result=value;}});return {status,result};}};
}

test('actual asset SQL searches all supported fields, combinations, literal wildcards, dates and costs without duplicates',async()=>{
  const api=fixture();
  try{
    for(const search of ['000239','Travel','Portable','lenOVo','T520','SN-00123','000456','Fair','2026-11-23','11/23/2026','23/11/2026','November 23, 2026','Nov 23, 2026','12345.5','12345.50','12,345.50','2029-12-15','12/15/2029','North Warehouse','battery','charger missing','Assigned','Jane Santos','EMP-0007','Accounting','Senior Analyst','Lenovo T520','  LENOVO   battery  ','50%','A_B','discount!']){
      const response=await api.get({search});assert.equal(response.status,200,search);assert.deepEqual(response.result.map(row=>row.id),[1],search);
    }
    assert.deepEqual((await api.get()).result.map(row=>row.id),[2,1]);
    assert.deepEqual((await api.get({page:'99',limit:'1'})).result.map(row=>row.id),[2,1]);
    for(const search of ['former custodian','OLD-EMP','50_','A%B',"' OR 1=1 --",'unfindable'])assert.deepEqual((await api.get({search})).result,[],search);
    assert.deepEqual((await api.get({search:'   '})).result.map(row=>row.id),[2,1]);
    assert.deepEqual((await api.get({search:'monitor'})).result.map(row=>row.id),[2]);
    assert.deepEqual((await api.get({search:'battery',status:'Assigned',category_id:'1',location_id:'1'})).result.map(row=>row.id),[1]);
    for(const filter of [{status:'Available'},{category_id:'2'},{location_id:'none'},{location_id:'2'}])assert.deepEqual((await api.get({search:'battery',...filter})).result,[]);
    assert.deepEqual((await api.get({location_id:'none'})).result.map(row=>row.id),[2]);
    assert.deepEqual((await api.get({category_id:'none',status:'Available'})).result.map(row=>row.id),[2]);
    for(const status of ['For Repair','Repairing']){
      api.db.prepare('UPDATE assets SET status=? WHERE id=2').run(status);
      assert.deepEqual((await api.get({status:'repair'})).result.map(row=>row.id),[2]);
    }
    api.db.prepare('UPDATE assets SET status=? WHERE id=2').run('For Disposal');
    assert.deepEqual((await api.get({status:'For Disposal'})).result.map(row=>row.id),[2]);
    assert.equal((await api.get({location_id:'invalid'})).status,400);
    await api.get({search:'50% A_B discount!'});
    assert.deepEqual(api.calls.at(-1).params,['%50!%%','%a!_b%','%discount!!%']);
    assert.doesNotMatch(api.calls.at(-1).sql,/50%|A_B|discount!/);
    assert.match(api.calls.at(-1).sql,/LIKE LOWER\(\?\) ESCAPE '!'/);
    assert.equal((await api.get({search:Array.from({length:33},(_,i)=>'term'+i).join(' ')})).status,400);
  }finally{api.db.close();}
});
