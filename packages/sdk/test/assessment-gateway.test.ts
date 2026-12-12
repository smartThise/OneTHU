import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryCookieJar, webvpnWrap } from '@onethu/core';
import { createCampusProxySession } from '../src/node/campusProxy.js';

const origin='https://jxgl.cic.tsinghua.edu.cn';
const upstream='http://jxgl.cic.tsinghua.edu.cn';
const home='/jxpg/f/xs/main';
const list='/jxpg/f/jxpg/wj/xs/pgkcList';
const submit='/jxpg/b/jxpg/pgjg/xs/zancunjs';
const documentRequest={headers:{'sec-fetch-dest':'document','sec-fetch-mode':'navigate'}};
const login=()=>new Response(null,{status:302,headers:{location:webvpnWrap(upstream+'/jxpg/f/loginon;jsessionid=mock')}});
const html=(value:string)=>new Response(value,{headers:{'content-type':'text/html; charset=utf-8'}});

function fixture(reply:(prepared:boolean)=>Response, prepare=async()=>{}){
  const requests:Array<{url:string;method?:string;body?:BodyInit|null}>=[];
  let preparations=0,prepared=false;
  const runtime={
    epoch:()=>1,
    assertCurrent(expected:number){assert.equal(expected,1);},
    status:()=>({authenticated:true}),
    http:{jar:new MemoryCookieJar()},
    async ensureCampusService(service:string){assert.equal(service,origin);preparations++;await prepare();prepared=true;},
    async fetch(url:string,init:RequestInit){requests.push({url,method:init.method,body:init.body});return reply(prepared);},
  };
  return {proxy:createCampusProxySession(runtime as any,[origin]),requests,preparations:()=>preparations};
}

test('teaching feedback renews official document entries after a service login redirect',async()=>{
  for(const path of [home,list]){
    const f=fixture(ready=>ready?html('<h1>学生课程学习反馈</h1>'):login());
    const response=await f.proxy.request(origin+path,documentRequest);
    assert.match(await response.text(),/学生课程学习反馈/);
    assert.deepEqual(f.requests.map(r=>r.url),[webvpnWrap(upstream+path),webvpnWrap(upstream+path)]);
    assert.equal(f.preparations(),1);
  }
});

test('teaching feedback recovers a WebVPN shell and stops after one unsuccessful renewal',async()=>{
  const f=fixture(()=>html('<script>var __vpn_hostname_data={}, __vpn_app_hostname_data={};</script>'));
  await assert.rejects(f.proxy.request(origin+home,documentRequest),{code:'GATEWAY_IDENTITY_SESSION_REQUIRED'});
  assert.equal(f.preparations(),1);
  assert.equal(f.requests.length,2);
});

test('expired feedback submissions and background loads do not renew or replay',async()=>{
  const f=fixture(()=>login());
  const form={method:'POST',body:'fixture=5',headers:{'sec-fetch-dest':'empty'}};
  await assert.rejects(f.proxy.request(origin+submit,form),{code:'GATEWAY_IDENTITY_SESSION_REQUIRED'});
  await assert.rejects(f.proxy.request(origin+list,{headers:{'sec-fetch-dest':'empty'}}),{code:'GATEWAY_IDENTITY_SESSION_REQUIRED'});
  assert.equal(f.preparations(),0);
  assert.deepEqual(f.requests,[{url:webvpnWrap(upstream+submit),method:'POST',body:form.body},{url:webvpnWrap(upstream+list),method:'GET',body:undefined}]);
});

test('a valid same-origin submission still forwards its original form exactly once',async()=>{
  const f=fixture(()=>Response.json({result:'success'}));
  const body='fixture=5';
  const response=await f.proxy.request(origin+submit,{method:'POST',body,headers:{origin}});
  assert.deepEqual(await response.json(),{result:'success'});
  assert.equal(f.preparations(),0);
  assert.deepEqual(f.requests,[{url:webvpnWrap(upstream+submit),method:'POST',body}]);
});
