const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {DatabaseSync}=require('node:sqlite');

test('dashboard filter URLs pass request security without accepting SQL in category IDs',()=>{
 const {validateRequest}=require('../services/http-security');
 for(const category_id of ['none','1',"1 OR 1=1"]){
  let result;
  validateRequest({query:{status:'Available',category_id}}, {}, error=>{result=error;});
  if(category_id.includes('OR'))assert.equal(result.status,400);else assert.equal(result,undefined);
 }
});

test('dashboard summary uses one read-only snapshot, counts each asset once and follows status changes',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE assets(id INTEGER PRIMARY KEY,status TEXT,category_id INTEGER);
 CREATE TABLE asset_categories(id INTEGER PRIMARY KEY,name TEXT);
 INSERT INTO asset_categories VALUES(1,'Laptops'),(2,'Monitors'),(3,'Empty category');
 INSERT INTO assets VALUES(1,'Available',1),(2,'Available',1),(3,'Available',2),(4,'Available',NULL),(5,'Assigned',1),(6,'For Repair',2),(7,'Repairing',2),(8,'For Disposal',1),(9,'Disposed',1);`);
 let handler,queries=0;const auth=()=>{};
 const source=fs.readFileSync('server.js','utf8');
 vm.runInNewContext(source.slice(source.indexOf("app.get('/api/dashboard/summary',"),source.indexOf("app.get('/dashboard',")),{
  requireLogin:auth,app:{get(path,middleware,fn){assert.equal(middleware,auth);handler=fn;}},pool:{async query(sql){queries++;assert.match(sql.trim(),/^SELECT/);return [db.prepare(sql).all()];}}
 });
 async function get(){let result;const before=queries;await handler({}, {set(key,value){assert.equal(value,'no-store');return this;},json(data){result=JSON.parse(JSON.stringify(data));},status(){throw Error('unexpected error');}});assert.equal(queries,before+1);assert.equal(result.available,result.available_categories.reduce((n,c)=>n+c.count,0));return result;}
 try{
  const initial=await get();assert.deepEqual([initial.total_assets,initial.available,initial.assigned,initial.for_repair,initial.for_disposal],[9,4,1,2,1]);
  assert.deepEqual(initial.available_categories,[{id:1,name:'Laptops',count:2},{id:2,name:'Monitors',count:1},{id:null,name:'Uncategorized',count:1}]);
  for(const status of ['Assigned','For Repair','For Disposal','Available']){db.prepare('UPDATE assets SET status=? WHERE id=1').run(status);assert.equal((await get()).available,status==='Available'?4:3);}
  db.exec("INSERT INTO assets VALUES(10,'Available',2)");assert.equal((await get()).available,5);
  db.exec('DELETE FROM assets');assert.deepEqual(await get(),{total_assets:0,available:0,assigned:0,for_repair:0,for_disposal:0,available_categories:[]});
 }finally{db.close();}
});
