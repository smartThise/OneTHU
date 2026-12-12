import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFetchMetadata, isInfoRouteLanding, isInfoNewsLanding, isGitlabOAuthAuthorize, campusLandingCategory } from '../src/policy.mjs';
const info='https://info.tsinghua.edu.cn';
const home='https://myhome.tsinghua.edu.cn';
const origins=new Set([info,home]);
const headers={'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-user':'?1'};
const navigation={method:'GET',hasBody:false};
const entry=info+'/f/info/route?id=ece02eecada569b9cae68be99461c98d';

test('teaching feedback accepts only official read-only landings from cross-site navigation',()=>{
 const origin='https://jxgl.cic.tsinghua.edu.cn';
 const allowed=new Set([origin]);
 for(const [route,category] of [['/jxpg/f/xs/main','assessment-home'],['/jxpg/f/jxpg/wj/xs/pgkcList','assessment-list']]){
  const page=new URL(origin+route);
  assert.doesNotThrow(()=>validateFetchMetadata(headers,page,allowed,navigation));
  assert.equal(campusLandingCategory(page),category);
  assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},page,allowed,navigation));
  assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-user':undefined},page,allowed,navigation));
  assert.throws(()=>validateFetchMetadata(headers,new URL(page.href+'?ticket=untrusted'),allowed,navigation));
 }
 const submit=new URL(origin+'/jxpg/b/jxpg/pgjg/xs/zancunjs');
 assert.throws(()=>validateFetchMetadata(headers,submit,allowed,{method:'POST',hasBody:true}));
 assert.doesNotThrow(()=>validateFetchMetadata({'sec-fetch-site':'same-origin',origin},submit,allowed,{method:'POST',hasBody:true}));
});

test('Madmodel sign-in accepts only its exact user-initiated login landing',()=>{
 const href='https://madmodel.cs.tsinghua.edu.cn/authLogin';
 const allowed=new Set(['https://madmodel.cs.tsinghua.edu.cn']);
 assert.doesNotThrow(()=>validateFetchMetadata(headers,new URL(href),allowed,navigation));
 for(const suffix of ['?ticket=untrusted','?redirect=https://other.example/','/']){
  assert.throws(()=>validateFetchMetadata(headers,new URL(href+suffix),allowed,navigation));
 }
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},new URL(href),allowed,navigation));
});

test('Info9 home admits only an exact user-initiated document navigation',()=>{
 const href='https://stu.cs.tsinghua.edu.cn/info/';
 const allowed=new Set(['https://stu.cs.tsinghua.edu.cn']);
 assert.doesNotThrow(()=>validateFetchMetadata(headers,new URL(href),allowed,navigation));
 assert.equal(campusLandingCategory(new URL(href)),'stu-info-home');
 for(const suffix of ['?','?next=/info/','api/auth/callback?code=untrusted&state=untrusted']){
  assert.throws(()=>validateFetchMetadata(headers,new URL(href+suffix),allowed,navigation));
 }
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},new URL(href),allowed,navigation));
 assert.throws(()=>validateFetchMetadata(headers,new URL(href),allowed,{method:'POST',hasBody:true}));
});

test('Info news article IDs admit only exact read-only top-level navigation',()=>{
 const base=info+'/f/info/xxfb_fg/xnzx/template/detail';
 const article=base+'?xxid=00112233445566778899aabbccddeeff';
 for(const id of ['00112233445566778899aabbccddeeff','00112233445566778899AABBCCDDEEFF']){
  const target=new URL(base+'?xxid='+id);
  assert.equal(isInfoNewsLanding(target),true);
  assert.equal(campusLandingCategory(target),'info-news-detail');
  for(const method of ['GET','HEAD'])assert.doesNotThrow(()=>validateFetchMetadata(headers,target,origins,{method,hasBody:false}));
 }
 for(const url of [article+'&xxid=00112233445566778899aabbccddeeff',article+'&url=https://other.test/',article+'&ticket=value',article+'&',article+'#',article+'#fragment',base+'?xxid=bad',base+'?x%78id=00112233445566778899aabbccddeeff',article.replace(info,'https://other.tsinghua.edu.cn'),article.replace('/template/detail','/template/delete')]){
  assert.equal(isInfoNewsLanding(new URL(url)),false,url);
  assert.throws(()=>validateFetchMetadata(headers,new URL(url),origins,navigation),url);
 }
 for(const method of ['POST','DELETE'])assert.throws(()=>validateFetchMetadata(headers,new URL(article),origins,{method,hasBody:false}));
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},new URL(article),origins,navigation));
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-user':undefined},new URL(article),origins,navigation));
});

test('user navigation accepts saved Info routes and numeric myhome notices',()=>{
 for(const href of [entry,info+'/f/info/route?id=routea0e943cd14c74d9b9a5416859c9ffd54',home+'/Netweb_List/News_notice_Detail.aspx?code=5697']){
  assert.doesNotThrow(()=>validateFetchMetadata(headers,new URL(href),origins,navigation));
  assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},new URL(href),origins,navigation));
  assert.throws(()=>validateFetchMetadata(headers,new URL(href),origins,{method:'POST',hasBody:true}));
 }
});
test('official Info application links accept only a saved service selector',()=>{
 const href=info+'/f/info/portal_fg/teacher/roamingToApp?yyfwid=02380C5D6E263477772F7AA7018A51AF';
 for(const value of [href,href+'&bz=app'])assert.doesNotThrow(()=>validateFetchMetadata(headers,new URL(value),origins,navigation));
 for(const suffix of ['&yyfwid=duplicate','&bz=other','&bz=app&bz=app','&url=https://evil.test/','&ticket=untrusted']){
  assert.throws(()=>validateFetchMetadata(headers,new URL(href+suffix),origins,navigation));
 }
 assert.throws(()=>validateFetchMetadata(headers,new URL(href),origins,{method:'POST',hasBody:false}));
});

const discover='https://discover.lib.tsinghua.edu.cn';
const bookSearch=discover+'/entrance/searchEntrance/sortList?query=any,contains,%E6%95%B0%E6%8D%AE%E7%BB%93%E6%9E%84&tab=default_tab&search_scope=default_scope&vid=86THU';
test('official library search links admit user navigation with basic and advanced search parameters',()=>{
 const advanced=discover+'/entrance/searchEntrance/classificationList?mode=advanced&query=title,contains,algorithms&query=creator,contains,Knuth&pfilter=lang,exact,eng&pfilter=rtype,exact,books&offset=10&sortBy=date&lang=en_US&detailMark=true&isOpenDialog=false';
 const filtered=bookSearch+'&qInclude='+encodeURIComponent('facet_rtype,exact,books')+'&multiFacets='+encodeURIComponent(JSON.stringify({lang:['chi']}))+'&pcAvailability=true&value='+encodeURIComponent('纸本图书');
 for (const href of [bookSearch,advanced,filtered]) {
  for (const site of ['same-site','cross-site']) for (const method of ['GET','HEAD']) {
   assert.doesNotThrow(()=>validateFetchMetadata({...headers,'sec-fetch-site':site},new URL(href),new Set([discover]),{method,hasBody:false}));
  }
  assert.equal(campusLandingCategory(new URL(href)),'library-search');
 }
});
test('library search navigation does not allow hidden actions, redirects or untrusted request provenance',()=>{
 for (const href of [
  bookSearch+'&ticket=secret',bookSearch+'&redirect=https://evil.test/',bookSearch+'&action=delete',bookSearch+'&vid=duplicate',
  bookSearch+'&sortBy=date&sortBy=title',bookSearch+'&offset=-1',bookSearch+'&offset=1e5',bookSearch+'&lang=../../other',
  bookSearch+'&value=%00',bookSearch+'&value=%0A',bookSearch+'&value=%5C',bookSearch+'&value=%zz',bookSearch+'&value=%E4',
  bookSearch+'#secret',bookSearch+'&mode=action',bookSearch+'&detailMark=delete',
  bookSearch.replace('/sortList','/delete'),bookSearch.replace('/entrance/searchEntrance/sortList','/tsinghuasearch/primo/listData'),
  bookSearch.replace(discover,'https://evil.test'),bookSearch+'&query='+('a'.repeat(8192)),
  bookSearch+Array.from({length:16},(_,i)=>'&query=any,contains,'+i).join(''),
 ]) assert.throws(()=>validateFetchMetadata(headers,new URL(href),new Set([discover]),navigation),href);
 for (const changed of [
  {'sec-fetch-user':undefined},{'sec-fetch-user':'?0'},{'sec-fetch-mode':'cors'},
  {'sec-fetch-dest':'iframe'},{'sec-fetch-dest':'empty'},{origin:discover},
 ]) assert.throws(()=>validateFetchMetadata({...headers,...changed},new URL(bookSearch),new Set([discover]),navigation));
 assert.throws(()=>validateFetchMetadata(headers,new URL(bookSearch),new Set(),navigation));
 for (const method of ['POST','DELETE']) assert.throws(()=>validateFetchMetadata(headers,new URL(bookSearch),new Set([discover]),{method,hasBody:true}));
 assert.throws(()=>validateFetchMetadata(headers,new URL(bookSearch),new Set([discover]),{method:'GET',hasBody:true}));
});
test('navigation cannot add arbitrary targets, ticket fields, duplicate IDs or origin data',()=>{
 for(const href of [entry+'&url=https://evil.test/',entry+'&id=other',entry+'#fragment',entry.replace('ece02eec','invalid'),home+'/Netweb_List/News_notice_Detail.aspx?code=5697&ticket=other',home+'/Netweb_List/News_notice_Detail.aspx?code=//evil.test']){
  assert.throws(()=>validateFetchMetadata(headers,new URL(href),origins,navigation));
 }
 assert.equal(isInfoRouteLanding(new URL(entry)),true);
 assert.equal(isInfoRouteLanding(new URL(entry.replace(info,'https://evil.test'))),false);
 assert.throws(()=>validateFetchMetadata({...headers,origin:'https://evil.test'},new URL(entry),origins,navigation));
});

test('GitLab OAuth authorization admits user navigation only for allowlisted HTTPS campus callbacks',()=>{
 const gitlab='https://git.tsinghua.edu.cn';
 const stu='https://stu.cs.tsinghua.edu.cn';
 const allowed=new Set([gitlab,stu]);
 const authorize=gitlab+'/oauth/authorize?'+new URLSearchParams({
  response_type:'code',
  client_id:'5b1fcdf09bcabb664ee0b7cb98011545dd89e676a547bca4b2aeaf3102c5d149',
  redirect_uri:stu+'/csnova/auth/gitlab/callback',
  scope:'read_user',
  state:'dbjftamhlDzGydrlNbyu2LOaW34NH4uM9c6LBxhm-fQ',
  code_challenge:'c1HJmVD-9b621qgrHPwGJLOcaQx66GMllmfdcG-uXc4',
  code_challenge_method:'S256',
 });
 const minimal=gitlab+'/oauth/authorize?'+new URLSearchParams({
  response_type:'code',
  client_id:'5b1fcdf09bcabb664ee0b7cb98011545dd89e676a547bca4b2aeaf3102c5d149',
  redirect_uri:stu+'/csnova/auth/gitlab/callback',
 });
 for(const href of [authorize,minimal]){
  assert.equal(isGitlabOAuthAuthorize(new URL(href),allowed),true);
  assert.equal(campusLandingCategory(new URL(href)),'gitlab-oauth-authorize');
  for(const site of ['same-site','cross-site'])for(const method of ['GET','HEAD']){
   assert.doesNotThrow(()=>validateFetchMetadata({...headers,'sec-fetch-site':site},new URL(href),allowed,{method,hasBody:false}));
  }
 }
 // Callback origin must be allowlisted in this gateway.
 assert.equal(isGitlabOAuthAuthorize(new URL(authorize),new Set([gitlab])),false);
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-site':'same-site'},new URL(authorize),new Set([gitlab]),navigation));
 for(const bad of [
  authorize.replace('response_type=code','response_type=token'),
  authorize.replace(encodeURIComponent(stu+'/csnova/auth/gitlab/callback'),encodeURIComponent('https://evil.example/cb')),
  authorize.replace(encodeURIComponent(stu+'/csnova/auth/gitlab/callback'),encodeURIComponent('http://stu.cs.tsinghua.edu.cn/csnova/auth/gitlab/callback')),
  authorize.replace(encodeURIComponent(stu+'/csnova/auth/gitlab/callback'),encodeURIComponent('https://id.tsinghua.edu.cn/callback')),
  authorize.replace(encodeURIComponent(stu+'/csnova/auth/gitlab/callback'),encodeURIComponent(stu+'/csnova/auth/gitlab/callback?extra=1')),
  authorize.replace(encodeURIComponent(stu+'/csnova/auth/gitlab/callback'),encodeURIComponent(stu+'/csnova/../evil')),
  authorize+'&extra=1',
  authorize+'&state=second',
  authorize+'&state=%250d%250ainjected',
  minimal+'&code_challenge_method=S256',
  minimal+'&code_challenge=too-short&code_challenge_method=S256',
  authorize.replace('/oauth/authorize','/oauth/token'),
 ]){
  assert.equal(isGitlabOAuthAuthorize(new URL(bad),allowed),false,bad);
  assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-site':'same-site'},new URL(bad),allowed,navigation),bad);
 }
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-dest':'iframe'},new URL(authorize),allowed,navigation));
 assert.throws(()=>validateFetchMetadata({...headers,'sec-fetch-user':undefined},new URL(authorize),allowed,navigation));
 assert.throws(()=>validateFetchMetadata(headers,new URL(authorize),allowed,{method:'POST',hasBody:false}));
});

test('THUTime can open the GitLab consent page without enrolling the lab origin', () => {
 const gitlab = 'https://git.tsinghua.edu.cn';
 const lab = 'https://lab.cs.tsinghua.edu.cn';
 const allowed = new Set([gitlab]);
 const authorize = new URL(gitlab + '/oauth/authorize?' + new URLSearchParams({
  response_type: 'code',
  client_id: 'e63571becda45ef3e9c308d1e8a7e326c56c2cf50e6ce3a462d177454f805bfc',
  redirect_uri: lab + '/se-projects/thutime/api/user/auth/callback/',
  scope: 'read_user openid profile email',
  state: 'synthetic-thutime-state',
  prompt: 'consent',
 }));
 const fromThuTime = { ...headers, 'sec-fetch-site': 'same-site', referer: lab + '/' };
 assert.equal(isGitlabOAuthAuthorize(authorize, allowed), true);
 assert.doesNotThrow(() => validateFetchMetadata(fromThuTime, authorize, allowed, navigation));
 for (const [key, value] of [
  ['client_id', 'another-oauth-client'],
  ['redirect_uri', lab + '/se-projects/another-app/callback/'],
  ['scope', 'read_user api'],
  ['prompt', 'none'],
 ]) {
  const different = new URL(authorize);
  different.searchParams.set(key, value);
  assert.equal(isGitlabOAuthAuthorize(different, allowed), false);
  assert.throws(() => validateFetchMetadata(fromThuTime, different, allowed, navigation));
 }
 assert.throws(() => validateFetchMetadata({ ...fromThuTime, referer: 'https://other.tsinghua.edu.cn/' }, authorize, allowed, navigation));
 assert.throws(() => validateFetchMetadata({ ...fromThuTime, 'sec-fetch-user': undefined }, authorize, allowed, navigation));
});
