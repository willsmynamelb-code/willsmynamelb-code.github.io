import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../review-service/worker.mjs';
const ORIGIN='https://tymetobegin.com',HOST='https://tyme-reader-reviews.example.workers.dev';
const schema=readFileSync(new URL('../review-service/schema.sql',import.meta.url),'utf8');
const sql=new DatabaseSync(':memory:');sql.exec(schema);
const adapter=database=>({prepare(query){let params=[];const wrapper={bind(...p){params=p;return wrapper},async first(){return database.prepare(query).get(...params)},async all(){return {results:database.prepare(query).all(...params)}},async run(){return {meta:{changes:Number(database.prepare(query).run(...params).changes)}}}};return wrapper}});
const DB=adapter(sql);
const env={DB,REVIEW_MODE:'public',REVIEW_API_ORIGIN:HOST,REVIEW_SUBMISSIONS_ENABLED:'true',TURNSTILE_SECRET:'synthetic-secret',REVIEW_HMAC_SECRET:'synthetic-key-for-local-test-not-real-12345'};
const migration=readFileSync(new URL('../review-service/migrations/0002_workshop_feedback.sql',import.meta.url),'utf8');
sql.exec(migration);
sql.exec(migration);
const active={...env,WORKSHOP_FEEDBACK_ENABLED:'true',WORKSHOP_RETENTION_ENABLED:'true',REVIEW_RETENTION_ENABLED:'true'};
const sample={resource:'personal',helpful:null,valuable:'',improve:'',token:'fixture'};
const request=(values={},method='POST',config=active,origin=ORIGIN,path='/workshop-feedback')=>worker.fetch(new Request(HOST+path,{
 method,headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'},
 body:method==='POST'?JSON.stringify({...sample,...values}):undefined
}),config);
globalThis.fetch=async (url,{body})=>{
 assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
 const {response}=JSON.parse(body);
 return Response.json({success:true,hostname:'tymetobegin.com',action:response==='wrong'?'reader_review':'workshop_feedback'});
};
test('default off, separate controls and no read access',async()=>{
 assert.equal((await request({},'POST',env)).status,404);
 assert.equal((await request({},'POST',{...active,WORKSHOP_RETENTION_ENABLED:'false'})).status,404);
 assert.equal((await request({},'GET')).status,405);
 assert.equal((await request({},'OPTIONS')).headers.get('Access-Control-Allow-Methods'),'POST, OPTIONS');
 assert.equal((await request({},'POST',active,'https://example.org')).status,403);
});
test('rejects unexpected fields, invalid payloads and wrong challenge',async()=>{
 for(const data of [{token:'wrong'},{resource:''},{helpful:6},{helpful:'2'},{improve:'x'.repeat(601)},{valuable:[]},{email:'a'},{token:''}])
   assert.equal((await request(data)).status,400);
});
test('separate storage, optional answers, atomic replay guard and rate limit',async()=>{
 const privateText='Synthetic private fixture';
 const full={resource:'facilitator',helpful:5,valuable:privateText,improve:'More room'};
 const pair=await Promise.all([request(full),request(full)]);
 assert.deepEqual(pair.map(r=>r.status).sort(),[201,400]);
 assert.deepEqual(await pair.find(r=>r.status===201).json(),{status:'received'});
 assert.equal(sql.prepare('SELECT valuable FROM workshop_feedback').get().valuable,privateText);
 assert.equal(sql.prepare('SELECT count(*) n FROM reviews').get().n,0);
 const publicList=await request({},'GET',active,ORIGIN,'/reviews');
 assert.equal(publicList.status,200);
 assert.ok(!(await publicList.text()).includes(privateText));
 for(let i=1;i<=4;i++) assert.equal((await request({token:'fresh'+i})).status,201);
 assert.equal((await request({token:'over'})).status,429);
});
test('cleanup continues after closing intake',async()=>{
 sql.exec("UPDATE workshop_feedback SET created_at='2020-01-01' WHERE helpful=5");
 await worker.scheduled({scheduledTime:Date.now()},{...active,WORKSHOP_FEEDBACK_ENABLED:'false'});
 assert.equal(sql.prepare('SELECT count(*) n FROM workshop_feedback').get().n,4);
});
