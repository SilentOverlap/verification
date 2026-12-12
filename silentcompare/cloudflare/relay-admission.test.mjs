import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardCompare } from './relay-admission.mjs';

const id = 'a1'.repeat(16);
const addr = '192.0.2.3';
const plans = [
  ['POST', '', 'INVITE_LIMIT', 30, 60],
  ['GET', '/response', 'RELAY_READ_LIMIT', 900, 10],
  ['PUT', '/offer', 'RELAY_WRITE_LIMIT', 180, 10],
  ['DELETE', '', 'RELAY_CANCEL_LIMIT', 60, 10],
];

function fixture() {
  let now = 0, deliveries = 0;
  const counters = new Map();
  const env = { COMPARE_RELAY: { getByName(name) {
    assert.equal(name.length, 2);
    return { fetch() { deliveries++; return new Response(null, {status:204}); } };
  } } };
  for (const [, , binding, limit, seconds] of plans) {
    env[binding] = { async limit(options) {
      const bucket = [binding, options.key, Math.floor(now / seconds)].join('/');
      const count = (counters.get(bucket) ?? 0) + 1;
      counters.set(bucket, count);
      return {success:count <= limit};
    } };
  }
  function send(method, path, headers={}, session=id, body) {
    const url = new URL('https://local.invalid/relay/' + session + path);
    const request = new Request(url, {method, body, headers:{
      'CF-Connecting-IP':addr, Authorization:'Bearer '+'a'.repeat(64), ...headers,
    }});
    return forwardCompare(request, url, env);
  }
  return {env, send, counters, advance(t){ now += t; }, sent:()=>deliveries};
}

for (const [method,path,binding,limit,seconds] of plans) {
  test(binding+' blocks excess before dispatch, isolates networks and resets',async()=>{
    const f=fixture();
    const burst=await Promise.all(Array.from({length:limit+3},(_,i)=>
      f.send(method,path,{Authorization:'Bearer '+i.toString(16).padStart(64,'0')},i.toString(16).padStart(32,'0'))));
    assert.equal(f.sent(),limit);
    assert.equal(burst.filter(r=>r.status===204).length,limit);
    for(const r of burst.slice(limit)){
      assert.equal(r.status,429);
      assert.equal(r.headers.get('Retry-After'),String(seconds));
      assert.equal(r.headers.get('Cache-Control'),'no-store');
      assert.equal(r.body,null);
    }
    assert.deepEqual([...f.counters.keys()],[binding+'/'+addr+'/0']);
    assert.equal((await f.send(method,path,{'CF-Connecting-IP':'2001:db8::7'})).status,204);
    for(const [other,stage] of plans) if(other!==method) assert.equal((await f.send(other,stage)).status,204);
    f.advance(seconds-1);
    assert.equal((await f.send(method,path)).status,429);
    f.advance(1);
    assert.equal((await f.send(method,path)).status,204);
  });
}

test('only valid protocol routes reach the relay',async()=>{
  const f=fixture();
  for(const [method,paths] of Object.entries({POST:['','/join'],GET:['/response','/consent','/offer','/reply','/done'],PUT:['/consent','/offer','/reply','/done'],DELETE:['']})){
    for(const path of ['','/join','/response','/consent','/offer','/reply','/done']){
      assert.equal((await f.send(method,path)).status,paths.includes(path)?204:405);
    }
  }
  assert.equal(f.sent(),12);
  assert.equal((await f.send('PATCH','/offer')).status,405);
  assert.equal((await f.send('GET','/offer?test')).status,404);
  assert.equal((await f.send('GET','/invalid')).status,404);
  assert.equal((await f.send('GET','/offer',{Origin:'https://other.invalid'})).status,403);
  assert.equal((await f.send('PUT','/offer',{'Content-Length':'25001'})).status,413);
  assert.equal((await f.send('DELETE','',{'Content-Length':'1'},id,'x')).status,400);
  assert.equal((await f.send('POST','/join',{Authorization:''})).status,404);
  assert.equal((await f.send('GET','/done',{Authorization:'bad'})).status,404);
  assert.equal(f.sent(),12);
});

test('cancellation still works with an empty stream and forwards only authorization',async()=>{
  const f=fixture();
  f.env.COMPARE_RELAY.getByName=()=>({fetch(req){
    assert.equal(req.method,'DELETE');
    assert.equal(req.body,null);
    assert.equal(req.headers.get('Authorization'),'Bearer '+'a'.repeat(64));
    assert.equal(req.headers.has('CF-Connecting-IP'),false);
    return new Response(null,{status:204});
  }});
  assert.equal((await f.send('DELETE','',{'Content-Length':'0'},id,'')).status,204);
});

test('every relay stage strips client metadata and preserves only its required data',async()=>{
  const f = fixture();
  const methods = {POST:['','/join'],GET:['/response','/consent','/offer','/reply','/done'],PUT:['/consent','/offer','/reply','/done'],DELETE:['']};
  for (const [method, paths] of Object.entries(methods)) for (const path of paths) {
    const body = method === 'POST' || method === 'PUT' ? '{"fixture":"opaque"}' : undefined;
    f.env.COMPARE_RELAY.getByName = () => ({async fetch(req) {
      const expected = {};
      if (method !== 'POST' || path) expected.authorization = 'Bearer '+'a'.repeat(64);
      if (body) expected['content-type'] = 'application/json';
      assert.deepEqual(Object.fromEntries(req.headers), expected);
      assert.equal(await req.text(), body ?? '');
      return new Response(null, {status:204});
    }});
    const response = await f.send(method,path,{
      'Content-Type':'application/json', Cookie:'fixture=true', 'User-Agent':'demo',
      'X-Forwarded-For':addr, 'CF-IPCountry':'XX', 'Referer':'https://local.invalid/private',
    },id,body);
    assert.equal(response.status,204);
  }
});

test('missing and failing counters never silently allow requests',async()=>{
  const f=fixture();
  for(const bad of [undefined,{limit:async()=>({})},{limit:async()=>{throw Error('unavailable')}}]){
    f.env.RELAY_WRITE_LIMIT=bad;
    assert.equal((await f.send('PUT','/reply')).status,503);
  }
  assert.equal(f.sent(),0);
  assert.equal((await f.send('DELETE','')).status,204);
});

test('15 pairs behind one address can poll, exchange and cancel together',async()=>{
  const {send}=fixture();
  for(let i=0;i<30;i++){
    const session=Math.floor(i/2).toString(16).padStart(32,'0');
    const ok=async(m,p)=>assert.equal((await send(m,p,{},session)).status,204);
    await ok('POST',i%2?'/join':'');
    for(let j=0;j<25;j++) await ok('GET','/consent');
    for(const stage of ['/consent','/offer','/reply','/done']){
      await ok('PUT',stage);
      await ok('GET',stage);
    }
    await ok('DELETE','');
  }
});
