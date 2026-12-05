import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './support.mjs';
import { Store } from '../store.mjs';

function browser(url) {
  const jar = new Map();
  return async (route,method='GET',body,extra={}) => {
    const headers = {cookie:[...jar].map(([k,v])=>k+'='+v).join('; '),...extra};
    if (method!=='GET') headers.Origin = url;
    if (body!==undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const encoded = headers['Content-Type']==='application/json' ? JSON.stringify(body) : body;
    const res = await fetch(url+route,{method,headers,body:encoded,redirect:'manual'});
    for (const cookie of res.headers.getSetCookie()) {
      const [name,value] = cookie.split(';')[0].split('=');
      if (value) jar.set(name,value); else jar.delete(name);
    }
    const result = (res.headers.get('content-type')||'').includes('json') ? await res.json() : await res.text();
    return {status:res.status,result,headers:res.headers};
  };
}
async function scenario(t, options) {
  const {url,stop} = await fixture(options);
  t.after(stop);
  return {url, makeVisitor:() => browser(url), async demo(id) {
    const req = browser(url);
    assert.equal((await req('/api/demo','POST',{id})).status,200);
    return req;
  }};
}

test('運営者登録は初期コードか期限付きの招待を要し、権限は運営アカウント単位',async t => {
  const bootstrap = 'TowaNote-local-operator-test-bootstrap';
  const {makeVisitor} = await scenario(t,{demo:false,operatorBootstrapCode:bootstrap});
  const owner = makeVisitor(), staff = makeVisitor(), outsider = makeVisitor();
  const manage = '/api/manage';
  const password = 'a distinct synthetic passphrase';
  assert.equal((await outsider(manage+'/accounts')).status,401);
  const signup = (request,email,invite) => request(manage+'/register','POST',{email,password,invite});
  assert.ok((await signup(outsider,'outsider@example.test','unrecognized code')).status>=400);
  assert.equal((await signup(owner,'owner@example.test',bootstrap)).status,201);
  assert.equal((await owner('/api/session')).result.me,null);
  const {result:first} = await owner(manage+'/accounts','POST',{name:'案内窓口'});
  const {result:second} = await owner(manage+'/accounts','POST',{name:'サポート窓口'});
  const a = first.account?.id ?? first.id;
  const b = second.account?.id ?? second.id;
  assert.ok(a && b && a!==b);
  assert.ok((await signup(outsider,'outsider@example.test',bootstrap)).status>=400);
  const {result:invite} = await owner(manage+'/accounts/'+a+'/invites','POST',{});
  const inviteCode = new URLSearchParams(new URL(invite.url).hash.slice(1)).get('invite');
  assert.ok(inviteCode && invite.expires>Date.now());
  assert.equal((await signup(staff,'staff@example.test',inviteCode)).status,201);
  assert.ok((await signup(outsider,'outsider@example.test',inviteCode)).status>=400);
  assert.deepEqual((await staff(manage+'/accounts')).result.accounts.map(item=>item.id),[a]);
  assert.equal((await staff(manage+'/accounts/'+b)).status,404);
  await staff(manage+'/logout','POST',{});
  assert.equal((await staff(manage+'/accounts')).status,401);
  assert.equal((await staff(manage+'/login','POST',{email:'staff@example.test',password})).status,200);
  assert.equal((await staff(manage+'/accounts/'+a)).status,200);
});

test('運営画面の個別対応は公式窓口の問い合わせだけを表示する',async t => {
  const {demo,makeVisitor} = await scenario(t,{operatorBootstrapCode:'unused-production-initial-code'});
  const [aki,nao] = await Promise.all([demo('aki'),demo('nao')]);
  const operator = makeVisitor();
  const manage = '/api/manage';
  assert.equal((await aki(manage+'/accounts')).status,401);
  assert.equal(Object.hasOwn((await operator(manage+'/session')).result,'bootstrap'),false);
  assert.equal((await operator(manage+'/register','POST',{email:'irrelevant@example.test',password:'synthetic passphrase',invite:'unused-production-initial-code'})).status,404);
  assert.equal((await operator(manage+'/demo','POST',{})).status,200);
  const {result:{accounts}} = await operator(manage+'/accounts');
  assert.ok(accounts.length>=2);
  const a = accounts[0].id, b = accounts[1].id;
  const {result:{room:personal}} = await aki('/api/dm','POST',{peer:'nao'});
  await aki('/api/rooms/'+personal+'/messages','POST',{body:'通常の非公開DM'});
  const {result:{room}} = await aki('/api/official-accounts/'+a+'/contact','POST',{});
  assert.equal((await aki('/api/official-accounts/'+a+'/contact','POST',{})).result.room,room);
  await aki('/api/rooms/'+room+'/messages','POST',{body:'公式窓口への問い合わせ'});
  assert.equal((await nao('/api/rooms/'+room+'/messages')).status,404);
  const conversations = account => manage+'/accounts/'+account+'/conversations/';
  assert.equal((await operator(conversations(a)+personal)).status,404);
  assert.equal((await operator(conversations(b)+room)).status,404);
  const {result:thread} = await operator(conversations(a)+room);
  assert.ok(thread.rows.some(row=>row.body==='公式窓口への問い合わせ'));
  await operator(conversations(a)+room,'POST',{body:'窓口からの回答'});
  const {result:history} = await aki('/api/rooms/'+room+'/messages');
  assert.ok(history.rows.some(row=>row.body==='窓口からの回答'));
  const {result:overview} = await operator(manage+'/accounts/'+a);
  assert.ok(overview.threads.some(thread=>thread.id===room));
  assert.ok(!overview.threads.some(thread=>thread.id===personal));
  assert.ok(overview.account.members>=1);
});

test('公開ルームの発見、参加後の履歴、退出後のアクセス範囲',async t => {
  const {demo,makeVisitor} = await scenario(t);
  const guest = makeVisitor();
  const aki = await demo('aki');
  const mina = await demo('mina');
  assert.equal((await guest('/api/discover')).status,401);
  const {result:{room}} = await aki('/api/rooms','POST',{title:'営業連絡',description:'日程を共有'});
  const roomUrl = '/api/rooms/'+room;
  const {result:{id}} = await aki(roomUrl+'/messages','POST',{body:'契約会議の持ち物'});
  const {result:found} = await mina('/api/discover?q='+encodeURIComponent('営業'));
  assert.equal(found.rooms[0].joined,0);
  assert.equal((await mina(roomUrl+'/messages')).status,404);
  assert.deepEqual((await mina('/api/search?q='+encodeURIComponent('契約会議'))).result,[]);
  assert.equal((await mina(roomUrl+'/join','POST')).status,200);
  assert.equal((await mina(roomUrl+'/messages')).result.rows[0].body,'契約会議の持ち物');
  assert.equal((await mina('/api/messages/'+id+'/save','POST',{enabled:true})).status,404);
  assert.equal((await mina('/api/saved')).status,404);
  assert.equal((await mina(roomUrl+'/leave','POST')).status,200);
  assert.equal((await mina(roomUrl+'/messages')).status,404);
  assert.deepEqual((await mina('/api/search?q='+encodeURIComponent('契約会議'))).result,[]);
  assert.equal((await aki(roomUrl+'/leave','POST')).status,403);
});

test('1対1の参加者、管理権限、編集・削除に伴う表示更新',async t => {
  const {demo} = await scenario(t);
  const [aki,nao,mina] = await Promise.all(['aki','nao','mina'].map(demo));
  const [one,two] = await Promise.all([aki('/api/dm','POST',{peer:'nao'}),nao('/api/dm','POST',{peer:'aki'})]);
  const room = one.result.room;
  assert.equal(two.result.room,room);
  const chat = '/api/rooms/'+room;
  assert.equal((await mina(chat+'/join','POST')).status,404);
  assert.equal((await mina(chat+'/members')).status,404);
  const {result:{id}} = await aki(chat+'/messages','POST',{body:'個別の初稿'});
  const message = '/api/messages/'+id;
  assert.equal((await nao(message+'/edit','PATCH',{body:'改訂'})).status,403);
  assert.equal((await nao(message+'/delete','POST')).status,403);
  assert.equal((await aki(message+'/edit','PATCH',{body:'個別の更新'})).status,200);
  await nao(message+'/pin','POST',{enabled:true});
  await nao(message+'/reaction','POST',{enabled:true,emoji:'👍'});
  await nao(chat+'/messages','POST',{body:'確認しました',reply:id});
  assert.deepEqual((await mina('/api/search?q='+encodeURIComponent('個別の更新'))).result,[]);
  assert.equal((await nao(chat+'/pins')).result[0].id,id);
  assert.equal((await aki(message+'/delete','POST')).status,200);
  const {result:{rows}} = await nao(chat+'/messages');
  assert.equal(rows.find(row=>row.id===id).body,'');
  assert.equal(rows.at(-1).reply_body,null);
  assert.deepEqual((await nao(chat+'/pins')).result,[]);
  assert.equal((await nao('/api/saved')).status,404);
  assert.equal((await nao(message+'/reaction','POST',{enabled:true,emoji:'👍'})).status,404);
});

test('Google・LINEのコールバック後にセッションを発行し、ログアウトで終了する',async t => {
  const subjects = [];
  const providers = {
    enabled:['google','line'],
    async start(provider,callback,flow) {
      assert.ok(flow.verifier && flow.nonce);
      return callback+'?code='+provider+'&state='+flow.state;
    },
    async finish(provider,callback,url,flow) {
      assert.equal(url.searchParams.get('code'),provider);
      assert.equal(url.searchParams.get('state'),flow.state);
      assert.equal(url.pathname,new URL(callback).pathname);
      subjects.push(provider);
      return {sub:'provider-specific-fixture',name:provider,email:'login-only@example.test',email_verified:true};
    }
  };
  const {url,makeVisitor} = await scenario(t,{demo:false,workspaceCode:'team-code',providers});
  for (const provider of providers.enabled) {
    const req = makeVisitor();
    assert.equal((await req('/auth/'+provider+'/start','POST',{})).status,403);
    const start = await req('/auth/'+provider+'/start','POST',{code:'team-code'});
    const callback = start.result.location.slice(url.length);
    assert.equal((await req(callback)).headers.get('location'),'/');
    const me = (await req('/api/session')).result.me;
    assert.equal(me.provider,provider);
    assert.equal(me.needsProfile,true);
    assert.equal(me.name,'');
    assert.equal((await req('/api/inbox')).status,403);
    assert.equal((await req('/api/profile','PATCH',{name:'昼の読者',avatar:'leaf'})).status,200);
    assert.equal((await req('/api/session')).result.me.needsProfile,false);
    assert.equal((await req('/api/contact')).result.email,'');
    assert.equal((await req('/api/contact/verify-start','POST',{email:'login-only@example.test'})).status,503);
    assert.equal((await req(callback)).headers.get('location'),'/?login=cancelled');
    assert.equal((await req('/api/logout','POST')).status,200);
    assert.equal((await req('/api/inbox')).status,401);
  }
  assert.deepEqual(subjects,['google','line']);
});

test('旧版で取り込まれたログインメールは連絡先確認に使わず、別途確認した連絡先は維持する',t=>{
  const store = new Store(':memory:','live');
  t.after(()=>store.db.close());
  const old = store.user('google','old-user').id;
  const current = store.user('google','contact-user').id;
  const past = Date.now()-1000;
  for (const uid of [old,current]) {
    store.run('INSERT INTO private_identities VALUES (?,?,1,?)',uid,'provider@example.test',past);
  }
  store.run('INSERT INTO user_contacts(uid,email,verified_at,updated) VALUES (?,?,?,?)',
    old,'provider@example.test',past,past);
  store.run('INSERT INTO user_contacts(uid,email,verified_at,updates,updated) VALUES (?,?,?,1,?)',
    current,'separate@example.test',past,past);
  store.prepareIdentity();
  assert.deepEqual(store.all('SELECT email FROM private_identities'),[]);
  const oldContact = store.get('SELECT email,verified_at FROM user_contacts WHERE uid=?',old);
  const currentContact = store.get('SELECT email,verified_at FROM user_contacts WHERE uid=?',current);
  assert.equal(oldContact.email,'');
  assert.equal(oldContact.verified_at,null);
  assert.equal(currentContact.email,'separate@example.test');
  assert.equal(currentContact.verified_at,past);
});

test('DM添付、リンク、メンション、私用メモと共有タスクの境界',async t => {
  const {demo} = await scenario(t);
  const [aki,nao,mina] = await Promise.all(['aki','nao','mina'].map(demo));
  const {result:{room}} = await aki('/api/dm','POST',{peer:'nao'});
  const path = '/api/rooms/'+room;
  assert.equal((await aki(path+'/note','PATCH',{body:'自分だけのメモ'})).status,200);
  assert.equal((await nao(path+'/note')).result.body,'');
  assert.equal((await mina(path+'/note')).status,404);
  const {result:{task}} = await aki(path+'/tasks','POST',{title:'次回の話題を決める'});
  assert.equal((await mina(path+'/tasks')).status,404);
  assert.equal((await nao(path+'/tasks/'+task.id,'PATCH',{done:true})).result.task.done,1);
  const upload = await aki(path+'/uploads','POST','配布資料の確認用テキスト',{'Content-Type':'text/plain','X-File-Name':'note.txt'});
  assert.equal(upload.status,201);
  const asset = '/api/attachments/'+upload.result.id;
  assert.equal((await nao(asset)).status,404);
  const message = await aki(path+'/messages','POST',{
    body:'参考 https://example.com/guide',attachments:[upload.result.id],mentions:['nao']
  });
  assert.equal(message.status,201);
  assert.equal((await mina(asset)).status,404);
  assert.equal((await mina(path+'/library?kind=files')).status,404);
  assert.equal((await nao(asset)).result,'配布資料の確認用テキスト');
  assert.match((await nao(asset)).headers.get('content-disposition'),/^attachment/);
  assert.equal((await nao(path+'/library?kind=links')).result.items[0].url,'https://example.com/guide');
  const received = (await nao(path+'/messages')).result.rows.at(-1);
  assert.equal(received.attachments[0].name,'note.txt');
  assert.equal(received.mentions[0].id,'nao');
  assert.equal((await aki('/api/messages/'+message.result.id+'/delete','POST')).status,200);
  assert.equal((await nao(asset)).status,404);
  assert.deepEqual((await nao(path+'/library?kind=files')).result.items,[]);
});

test('既読共有はDMの相互同意後のみ。公開ルームでは個別の名前を返さない',async t => {
  const {demo} = await scenario(t);
  const [aki,nao,mina] = await Promise.all(['aki','nao','mina'].map(demo));
  const {result:{room}} = await aki('/api/dm','POST',{peer:'nao'});
  const path = '/api/rooms/'+room;
  const old = (await aki(path+'/messages','POST',{body:'共有設定より前の投稿'})).result.id;
  await new Promise(resolve => setTimeout(resolve,5));
  for (const [req,name] of [[aki,'あき'],[nao,'なお']]) {
    assert.equal((await req('/api/profile','PATCH',{name,avatar:'sun',shareReads:true})).status,200);
  }
  const recent = (await aki(path+'/messages','POST',{body:'共有設定より後の投稿'})).result.id;
  await nao(path+'/seen','POST',{id:recent});
  const read = mid => '/api/messages/'+mid+'/receipts';
  assert.deepEqual((await aki(read(old))).result,{kind:'dm',count:null,people:[]});
  assert.equal((await aki(read(recent))).result.people[0].name,'なお');
  assert.equal((await mina(read(recent))).status,404);
  assert.equal((await nao(read(recent))).status,404);
  const roomMessage = (await aki('/api/rooms/general/messages','POST',{body:'公開会話の確認'})).result.id;
  await nao('/api/rooms/general/seen','POST',{id:roomMessage});
  assert.deepEqual((await aki(read(roomMessage))).result,{kind:'room',count:null,people:[]});
});

test('作品案内はルーム管理者が許可済み外部URLを登録・撤回できる',async t => {
  const {demo} = await scenario(t);
  const [aki,nao] = await Promise.all(['aki','nao'].map(demo));
  const path = '/api/rooms/general/articles';
  assert.equal((await nao(path)).result.items[0].preview,true);
  assert.equal((await nao(path,'POST',{title:'禁止',url:'https://codoc.jp/example'})).status,403);
  assert.equal((await aki(path,'POST',{title:'外部',url:'https://example.com/'})).status,400);
  const {result:{article}} = await aki(path,'POST',{title:'公開した読み物',url:'https://codoc.jp/example'});
  assert.equal(article.provider,'codoc');
  assert.equal((await nao(path)).result.items[0].preview,false);
  assert.equal((await aki(path+'/'+article.id,'PATCH',{remove:true})).status,200);
  assert.equal((await nao(path)).result.items[0].preview,true);
});

test('メール変更の送信に連続で失敗しても、確認済み連絡先と同意は保持される',async t => {
  const pending = [];
  let code;
  const sendMail = async message => {
    if (message.to==='first@example.test') {
      code = message.text.match(/\d{6}/)[0];
      return;
    }
    return new Promise((_resolve,reject)=>pending.push(reject));
  };
  const {demo} = await scenario(t,{sendMail});
  const req = await demo('aki');
  assert.equal((await req('/api/contact/verify-start','POST',{email:'first@example.test'})).status,200);
  assert.equal((await req('/api/contact/verify-confirm','POST',{code})).status,200);
  assert.equal((await req('/api/contact','PATCH',{outage:true,updates:true})).status,200);
  const old = req('/api/contact/verify-start','POST',{email:'other@example.test'});
  const newer = req('/api/contact/verify-start','POST',{email:'another@example.test'});
  for (let spin=0; spin<100 && pending.length!==2; spin++) await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(pending.length,2);
  pending[0](new Error('simulated outage'));
  pending[1](new Error('simulated outage'));
  assert.equal((await old).status,503);
  assert.equal((await newer).status,503);
  const {result:contact} = await req('/api/contact');
  assert.equal(contact.email,'first@example.test');
  assert.equal(contact.verified,true);
  assert.equal(contact.outage,true);
  assert.equal(contact.updates,true);
  assert.equal(contact.pendingEmail,'');
});

test('体験モード用データベースを認証モードで開けない',async t => {
  const dir = await mkdtemp(join(tmpdir(),'relay-mode-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const db = join(dir,'chat.sqlite');
  const store = new Store(db,'demo');
  store.db.close();
  assert.throws(() => new Store(db,'live'),/separate database files/);
});

test('同じ下書きの再送は同じIDを返し、履歴は再起動後も保持される', async t => {
  const dir = await mkdtemp(join(tmpdir(),'relay-retry-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const dbFile = join(dir,'chat.sqlite');
  const first = await fixture({dbFile});
  const posted = {body:'障害時の確認メモ',request:'9a673976-828f-4d40-adf7-b893d3faee6b'};
  let mid;
  try {
    const req = browser(first.url);
    await req('/api/demo','POST',{id:'aki'});
    const sent = await req('/api/rooms/general/messages','POST',posted);
    assert.equal(sent.status,201);
    mid = sent.result.id;
  } finally { await first.stop(); }
  const second = await fixture({dbFile});
  try {
    const req = browser(second.url);
    await req('/api/demo','POST',{id:'aki'});
    const retried = await req('/api/rooms/general/messages','POST',posted);
    assert.equal(retried.status,200);
    assert.equal(retried.result.id,mid);
    const {result:{rows}} = await req('/api/rooms/general/messages');
    assert.equal(rows.filter(row=>row.body===posted.body).length,1);
  } finally { await second.stop(); }
});

test('古いメッセージを遡り、結果から移動できる。既読位置は後退しない',async t => {
  const {demo} = await scenario(t);
  const [poster,reader] = await Promise.all(['aki','nao'].map(demo));
  const room = '/api/rooms/general';
  const first = (await poster(room+'/messages','POST',{body:'4月分の共有資料'})).result.id;
  for (let index=0; index<54; index++) {
    assert.equal((await poster(room+'/messages','POST',{body:'更新 '+index})).status,201);
  }
  const recent = (await reader(room+'/messages')).result;
  assert.equal(recent.rows.length,50);
  assert.equal(recent.more,true);
  const page = (await reader(room+'/messages?before='+recent.rows[0].id)).result;
  assert.ok(page.rows.some(row=>row.id===first));
  const around = (await reader(room+'/messages?around='+first)).result;
  assert.ok(around.rows.some(row=>row.id===first));
  await reader(room+'/seen','POST',{id:recent.rows.at(-1).id});
  await reader(room+'/seen','POST',{id:first});
  assert.equal((await reader('/api/inbox')).result.find(row=>row.id==='general').unread,0);
});
