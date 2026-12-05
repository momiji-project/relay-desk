import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { Store } from '../store.mjs';
import { createCommunity } from '../community.mjs';

const jpeg=Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMQD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAAAwEBAQEAAAAAAAAAAAAAAAAAAAQFEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAGAAgAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AsAxEIAAAAAD/2Q==','base64');
const jpegHeaders={'Content-Type':'image/jpeg'};

function browser(url) {
  const jar=new Map();
  return async (route,method='GET',body,extra={})=>{
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; '),...extra};
    if(method!=='GET'&&method!=='HEAD') headers.Origin=url;
    if(body!==undefined&&!headers['Content-Type']) headers['Content-Type']='application/json';
    const payload=headers['Content-Type']==='application/json' ? JSON.stringify(body) : body;
    const response=await fetch(url+route,{method,headers,body:payload,redirect:'manual'});
    for(const cookie of response.headers.getSetCookie()) {
      const [name,value]=cookie.split(';')[0].split('=');
      if(value) jar.set(name,value); else jar.delete(name);
    }
    const type=response.headers.get('content-type')||'';
    const result=type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return {status:response.status,result,headers:response.headers};
  };
}

async function setup(t,options={}) {
  const {url,stop}=await fixture(options);
  t.after(stop);
  const operator=browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const accounts=(await operator('/api/manage/accounts')).result.accounts;
  const member=browser(url);
  assert.equal((await member('/api/demo','POST',{id:'aki'})).status,200);
  const account=accounts[0].id;
  const room=(await member('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  return {url,operator,member,account,otherAccount:accounts[1].id,room};
}

function upload(request,path,name,body) {
  return request(path,'POST',body,{'Content-Type':'text/plain','x-file-name':encodeURIComponent(name)});
}

test('軽量プレビューは原本を読み込まず、会話と投稿者の権限を守る',async t=>{
  const objects=new Map();
  let originalReads=0;
  const media={
    async put(id,body) { objects.set(id,body); },
    async get(id) { originalReads++; return objects.get(id); },
    async delete(id) { objects.delete(id); }
  };
  const {url,operator,member,account,otherAccount,room}=await setup(t,{media});
  const outsider=browser(url);
  await outsider('/api/demo','POST',{id:'nao'});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const base='/api/rooms/'+room;
  const staged=await member(base+'/uploads','POST',png,{
    'Content-Type':'image/png','x-file-name':encodeURIComponent('写真の検証.png')
  });
  assert.equal(staged.status,201);
  const id=staged.result.id;
  const preview='/api/attachments/'+id+'/preview';
  const management='/api/manage/accounts/'+account+'/conversations/'+room+'/attachments/'+id+'/preview';
  assert.equal((await member(preview,'PUT',png,jpegHeaders)).status,415);
  assert.ok([200,201,204].includes((await member(preview,'PUT',jpeg,jpegHeaders)).status));
  assert.equal((await member(preview)).status,404);
  const posted=await member(base+'/messages','POST',{body:'',attachments:[id],request:crypto.randomUUID()});
  assert.equal(posted.status,201);
  const memberHistory=(await member(base+'/messages')).result.rows.at(-1).attachments[0];
  assert.equal(memberHistory.preview,true);
  assert.equal((await member(base+'/library?kind=images')).result.items[0].preview,true);
  assert.ok([403,404].includes((await outsider(preview)).status));
  assert.ok([403,404].includes((await operator(management,'PUT',jpeg,jpegHeaders)).status));
  const operatorPreview=await operator(management);
  assert.equal(operatorPreview.status,200);
  assert.deepEqual(operatorPreview.result,jpeg);
  const publicPreview=await member(preview);
  assert.equal(publicPreview.status,200);
  assert.deepEqual(publicPreview.result,jpeg);
  assert.match(publicPreview.headers.get('cache-control'),/no-store/);
  assert.equal((await operator(management.replace(account,otherAccount))).status,404);
  assert.equal(originalReads,0);
  const original=await member('/api/attachments/'+id);
  assert.deepEqual(original.result,png);
  assert.equal(originalReads,1);
  assert.equal((await member('/api/messages/'+posted.result.id+'/delete','POST')).status,200);
  assert.equal((await member(preview)).status,404);
});

test('既存動画の遅延生成は投稿時刻から180日で終了し、原本は引き続き取得できる',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.seed();
  const original=Buffer.from('fixture original media');
  const published=Date.now()-30*24*60*60*1000;
  let clock=Date.now();
  let originalReads=0;
  const community=createCommunity(store,{
    media:{get:async()=>{originalReads++;return original;},delete:async()=>{}},now:()=>clock
  });
  const room=store.get('SELECT room FROM members WHERE uid=? LIMIT 1','aki').room;
  const {id:mid}=store.get('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?) RETURNING id',
    room,'aki','旧動画',published);
  const id=crypto.randomUUID();
  store.run(`INSERT INTO community_attachments(id,room,uid,mid,name,type,size,at,ready)
    VALUES (?,?,?,?,?,?,?,?,1)`,id,room,'aki',mid,'旧動画.mp4','video/mp4',original.length,published);
  const attachment='/api/attachments/'+id;
  async function fetchRaw(path,method='GET',body) {
    let output;
    const requireThat=(condition,status)=>{ if(!condition) throw Object.assign(new Error('rejected'),{status}); };
    try {
      await community.raw({path,method,user:{id:'aki'},stillAuthorized:()=>true,requireThat,
        req:{headers:body?{'content-type':'image/jpeg'}:{},body:body?new Response(body).body:undefined},
        json:(_res,status,value)=>{output={status,body:value};},
        res:{writeHead(status) {return {end(value){output={status,body:value};}};}}
      });
    } catch(error) {
      if(!error.status) throw error;
      return {status:error.status};
    }
    return output;
  }
  const preview=attachment+'/preview';
  assert.equal((await fetchRaw(preview)).status,404);
  assert.ok([200,201,204].includes((await fetchRaw(preview,'PUT',jpeg)).status));
  const boundary=published+180*24*60*60*1000;
  clock=boundary-1;
  assert.equal((await fetchRaw(preview)).status,200);
  clock=boundary;
  assert.equal((await fetchRaw(preview)).status,404);
  await community.sweep();
  assert.ok([403,404,410].includes((await fetchRaw(preview,'PUT',jpeg)).status));
  assert.equal(originalReads,0);
  assert.deepEqual((await fetchRaw(attachment)).body,original);
  assert.equal(originalReads,1);
});

test('公式1対1の添付を利用者とBusinessが双方向で送受信できる',async t=>{
  const {operator,member,account,room}=await setup(t);
  const memberBody=Buffer.from('member attachment');
  const memberUpload=await upload(member,'/api/rooms/'+room+'/uploads','利用者.txt',memberBody);
  assert.equal(memberUpload.status,201);
  assert.equal((await member('/api/rooms/'+room+'/messages','POST',{
    body:'',attachments:[memberUpload.result.id],request:crypto.randomUUID()
  })).status,201);

  const root='/api/manage/accounts/'+account+'/conversations/'+room;
  const businessView=await operator(root);
  assert.equal(businessView.status,200);
  assert.equal(businessView.result.attachmentsEnabled,true);
  assert.equal(businessView.result.attachmentMaxBytes,20_000_000);
  const incoming=businessView.result.rows.at(-1).attachments[0];
  assert.equal(incoming.name,'利用者.txt');
  const download=await operator(root+'/attachments/'+incoming.id);
  assert.equal(download.status,200);
  assert.deepEqual(download.result,memberBody);
  assert.match(download.headers.get('content-disposition'),/^attachment;/);
  assert.equal(download.headers.get('x-content-type-options'),'nosniff');
  const head=await operator(root+'/attachments/'+incoming.id,'HEAD');
  assert.equal(head.status,200);
  assert.equal(head.headers.get('content-length'),String(memberBody.length));
  const range=await operator(root+'/attachments/'+incoming.id,'GET',undefined,{Range:'bytes=1-5'});
  assert.equal(range.status,206);
  assert.deepEqual(range.result,memberBody.subarray(1,6));

  const businessBody=Buffer.from('business attachment');
  const businessUpload=await upload(operator,root+'/uploads','運営.txt',businessBody);
  assert.equal(businessUpload.status,201);
  const request=crypto.randomUUID();
  const first=await operator(root,'POST',{body:'',attachments:[businessUpload.result.id],request});
  assert.equal(first.status,201);
  assert.equal(first.result.message.attachments[0].name,'運営.txt');
  const repeated=await operator(root,'POST',{body:'',attachments:[businessUpload.result.id],request});
  assert.equal(repeated.status,200);
  assert.equal(repeated.result.message.id,first.result.message.id);
  const memberRows=(await member('/api/rooms/'+room+'/messages')).result.rows;
  const outgoing=memberRows.find(row=>row.id===first.result.message.id).attachments;
  assert.equal(outgoing.length,1);
  assert.deepEqual((await member('/api/attachments/'+outgoing[0].id)).result,businessBody);
});

test('公式グループでもBusiness添付を同じ会話参加者だけへ届ける',async t=>{
  const {url,operator,member,account}=await setup(t);
  const accountRoot='/api/manage/accounts/'+account;
  const group=(await operator(accountRoot+'/groups','POST',{title:'添付グループ',description:'',visibility:'public'})).result.room;
  assert.equal((await member('/api/rooms/'+group+'/join','POST')).status,200);
  const peer=browser(url);
  assert.equal((await peer('/api/demo','POST',{id:'nao'})).status,200);
  assert.equal((await peer('/api/rooms/'+group+'/join','POST')).status,200);
  const conversation=accountRoot+'/conversations/'+group;
  const staged=await upload(operator,conversation+'/uploads','グループ.txt',Buffer.from('group file'));
  assert.equal(staged.status,201);
  const sent=await operator(conversation,'POST',{
    body:'グループ資料',attachments:[staged.result.id],request:crypto.randomUUID()
  });
  assert.equal(sent.status,201);
  const row=(await member('/api/rooms/'+group+'/messages')).result.rows.find(item=>item.id===sent.result.message.id);
  assert.equal(row.attachments[0].name,'グループ.txt');
  assert.deepEqual((await member('/api/attachments/'+row.attachments[0].id)).result,Buffer.from('group file'));
  const mention=await member('/api/rooms/'+group+'/messages','POST',{
    body:'確認をお願いします',mentions:['nao'],request:crypto.randomUUID()
  });
  assert.equal(mention.status,201);
  const memberRow=(await member('/api/rooms/'+group+'/messages')).result.rows.find(item=>item.id===mention.result.id);
  assert.equal(memberRow.mentions[0].id,'nao');
  const businessRow=(await operator(conversation)).result.rows.find(item=>item.id===mention.result.id);
  assert.equal(Object.hasOwn(businessRow,'mentions'),false);
});

test('Business添付のGETだけを運営者単位で制限しHEADはストレージ取得を増やさない',async t=>{
  const {operator,account,room}=await setup(t);
  const root='/api/manage/accounts/'+account+'/conversations/'+room;
  const staged=await upload(operator,root+'/uploads','繰返し.txt',Buffer.from('rate limited'));
  const sent=await operator(root,'POST',{body:'',attachments:[staged.result.id],request:crypto.randomUUID()});
  const endpoint=root+'/attachments/'+sent.result.message.attachments[0].id;
  for(let count=0;count<240;count++) assert.equal((await operator(endpoint)).status,200);
  assert.equal((await operator(endpoint)).status,429);
  assert.equal((await operator(endpoint,'HEAD')).status,200);
});

test('同時アップロードを2件へ制限し完了後に容量を解放する',async t=>{
  const objects=new Map();
  const releases=[];
  let blocking=true;
  let startedResolve;
  const started=new Promise(resolve=>{startedResolve=resolve;});
  const media={
    maxBytes:20_000_000,
    async put(id,body) {
      if(blocking) {
        await new Promise(resolve=>{
          releases.push(resolve);
          if(releases.length===2) startedResolve();
        });
      }
      objects.set(id,body);
    },
    get:id=>objects.get(id),
    delete:id=>objects.delete(id)
  };
  const {operator,account,room}=await setup(t,{media});
  const uploads='/api/manage/accounts/'+account+'/conversations/'+room+'/uploads';
  const first=upload(operator,uploads,'同時1.txt',Buffer.from('one'));
  const second=upload(operator,uploads,'同時2.txt',Buffer.from('two'));
  await started;
  assert.equal((await upload(operator,uploads,'同時3.txt',Buffer.from('three'))).status,429);
  blocking=false;
  for(const release of releases) release();
  assert.deepEqual((await Promise.all([first,second])).map(result=>result.status),[201,201]);
  assert.equal((await upload(operator,uploads,'同時4.txt',Buffer.from('four'))).status,201);
});

test('Workerの停止したbodyは408で終了し同時アップロード枠を解放する',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.seed();
  const member=store.get(`SELECT m.room,m.uid FROM members m JOIN users u ON u.id=m.uid
    WHERE u.provider='demo' LIMIT 1`);
  const objects=new Map();
  const media={
    maxBytes:20_000_000,
    put:(id,body)=>objects.set(id,body),
    get:id=>objects.get(id),
    delete:id=>objects.delete(id)
  };
  const community=createCommunity(store,{media,baseUrl:'http://127.0.0.1',
    uploadReadTimeoutMs:80,uploadReadIdleMs:20});
  const requireThat=(condition,status,message)=>{
    if(!condition) throw Object.assign(new Error(message),{status});
  };
  let canceled=0;
  const stalled=()=>new ReadableStream({cancel(){canceled++;}});
  const invoke=body=>community.operatorAttachments.upload(member.room,{
    req:{headers:{'x-file-name':'worker.txt','content-type':'text/plain'},body},res:{},user:{id:member.uid},
    json:()=>{},requireThat,stillAuthorized:()=>true
  });
  const first=invoke(stalled());
  const second=invoke(stalled());
  await Promise.resolve();
  await assert.rejects(invoke(stalled()),error=>error.status===429);
  const results=await Promise.allSettled([first,second]);
  assert.deepEqual(results.map(result=>result.reason?.status),[408,408]);
  assert.equal(canceled,2);

  let status;
  await community.operatorAttachments.upload(member.room,{
    req:{headers:{'x-file-name':'worker.txt','content-type':'text/plain'},body:new ReadableStream({
      start(controller){controller.enqueue(Buffer.from('released'));controller.close();}
    })},res:{},user:{id:member.uid},json:(_res,value)=>{status=value;},requireThat,stillAuthorized:()=>true
  });
  assert.equal(status,201);
});

test('Business添付は運営アカウント・会話・Cookie境界を越えない',async t=>{
  const {url,operator,member,account,otherAccount,room}=await setup(t);
  const root='/api/manage/accounts/'+account+'/conversations/'+room;
  const staged=await upload(operator,root+'/uploads','境界.txt',Buffer.from('scoped'));
  assert.equal(staged.status,201);
  const sent=await operator(root,'POST',{body:'',attachments:[staged.result.id],request:crypto.randomUUID()});
  const file=sent.result.message.attachments[0].id;
  assert.equal((await operator('/api/manage/accounts/'+otherAccount+'/conversations/'+room+'/attachments/'+file)).status,404);
  assert.equal((await member(root+'/attachments/'+file)).status,401);
  assert.equal((await browser(url)(root+'/attachments/'+file)).status,401);

  const peer=browser(url);
  assert.equal((await peer('/api/demo','POST',{id:'nao'})).status,200);
  const ordinary=(await member('/api/dm','POST',{peer:'nao'})).result.room;
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+ordinary+'/attachments/'+file)).status,404);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+ordinary)).status,404);
});

test('配信専用モードはBusiness添付の新規保存を止め、既存添付は表示できる',async t=>{
  const {operator,account,room}=await setup(t);
  const root='/api/manage/accounts/'+account;
  const conversation=root+'/conversations/'+room;
  const staged=await upload(operator,conversation+'/uploads','保存済み.txt',Buffer.from('before broadcast'));
  const sent=await operator(conversation,'POST',{body:'',attachments:[staged.result.id],request:crypto.randomUUID()});
  assert.equal(sent.status,201);
  assert.equal((await operator(root+'/settings','PATCH',{
    mode:'broadcast',greetingEnabled:false,greeting:''
  })).status,200);
  assert.equal((await upload(operator,conversation+'/uploads','停止.txt',Buffer.from('blocked'))).status,409);
  assert.equal((await operator(conversation,'POST',{body:'停止'})).status,409);
  assert.equal((await operator(conversation+'/attachments/'+sent.result.message.attachments[0].id)).status,200);
});

test('保存・取得の待機中に運営セッションが失効すると添付を確定・返却しない',async t=>{
  const objects=new Map();
  let putRelease;
  let getRelease;
  let putStartedResolve;
  let getStartedResolve;
  let blockNextPut=true;
  let canceled=false;
  const putStarted=new Promise(resolve=>{putStartedResolve=resolve;});
  const getStarted=new Promise(resolve=>{getStartedResolve=resolve;});
  const media={
    maxBytes:20_000_000,
    async put(id,body) {
      if(blockNextPut) {
        blockNextPut=false;
        putStartedResolve();
        await new Promise(resolve=>{putRelease=resolve;});
      }
      objects.set(id,body);
    },
    async get(id) {
      getStartedResolve();
      await new Promise(resolve=>{getRelease=resolve;});
      return {status:200,body:new ReadableStream({
        start(controller) { controller.enqueue(objects.get(id)); },
        cancel() { canceled=true; }
      })};
    },
    async delete(id) { objects.delete(id); }
  };
  const {url,stop}=await fixture({media});
  t.after(stop);
  let operator=browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const account=(await operator('/api/manage/accounts')).result.accounts[0].id;
  const member=browser(url);
  await member('/api/demo','POST',{id:'aki'});
  const room=(await member('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const root='/api/manage/accounts/'+account+'/conversations/'+room;

  const pending=upload(operator,root+'/uploads','失効.txt',Buffer.from('pending'));
  await putStarted;
  assert.equal((await operator('/api/manage/logout','POST')).status,200);
  putRelease();
  assert.equal((await pending).status,401);
  assert.equal(objects.size,1);

  operator=browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const failedId=[...objects.keys()][0];
  assert.equal((await operator(root,'POST',{
    body:'利用できない添付',attachments:[failedId],request:crypto.randomUUID()
  })).status,400);
  const staged=await upload(operator,root+'/uploads','取得中.txt',Buffer.from('download pending'));
  const sent=await operator(root,'POST',{body:'',attachments:[staged.result.id],request:crypto.randomUUID()});
  const id=sent.result.message.attachments[0].id;
  const pendingDownload=operator(root+'/attachments/'+id);
  await getStarted;
  assert.equal((await operator('/api/manage/logout','POST')).status,200);
  getRelease();
  assert.equal((await pendingDownload).status,404);
  assert.equal(canceled,true);
});
