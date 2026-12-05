import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { Store } from '../store.mjs';

test('アクセス設定の保存に失敗したルームは公開されない',t=>{
  const store = new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.seed();
  assert.throws(()=>store.createRoom('aki','保存に失敗したロック付きルーム','',()=>{
    throw new Error('storage unavailable');
  }),/storage unavailable/);
  assert.equal(store.get('SELECT id FROM rooms WHERE title=?','保存に失敗したロック付きルーム'),undefined);
});

function browser(url) {
  const jar = new Map();
  return async (route,method='GET',body) => {
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if (method!=='GET') headers.Origin=url;
    if (body!==undefined) headers['Content-Type']='application/json';
    const response=await fetch(url+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    for (const cookie of response.headers.getSetCookie()) {
      const [key,value]=cookie.split(';')[0].split('=');
      if (value) jar.set(key,value); else jar.delete(key);
    }
    const result=(response.headers.get('content-type') || '').includes('json') ?
      await response.json() : await response.text();
    return {status:response.status,result,headers:response.headers};
  };
}

async function demo(url,id) {
  const request=browser(url);
  assert.equal((await request('/api/demo','POST',{id})).status,200);
  return request;
}

test('招待URLとQRコードから、パスワード付きグループに参加できる',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const owner=await demo(url,'aki');
  const guest=await demo(url,'nao');
  const created=await owner('/api/rooms','POST',{
    title:'招待制の読書会',description:'今月の一冊',access:'password',password:'変わらない記録2026'
  });
  assert.equal(created.status,201);
  const room=created.result.room;
  const access=await owner('/api/rooms/'+room+'/access');
  assert.equal(access.status,200);
  assert.equal(access.result.mode,'password');
  assert.equal(access.result.locked,true);
  assert.match(access.result.inviteUrl,/\?invite=[A-Za-z0-9_-]{32}$/);
  assert.doesNotMatch(JSON.stringify(access.result),/変わらない記録2026/);

  const token=new URL(access.result.inviteUrl).searchParams.get('invite');
  const preview=await guest('/api/invites/'+token);
  assert.deepEqual({...preview.result,members:Number(preview.result.members)},{
    room,title:'招待制の読書会',description:'今月の一冊',members:1,joined:false,locked:true
  });
  assert.equal((await guest('/api/invites/'+token+'/join','POST',{password:'間違ったパスワード'})).status,403);
  assert.equal((await guest('/api/rooms/'+room+'/messages')).status,404);
  assert.equal((await guest('/api/invites/'+token+'/join','POST',{password:'変わらない記録2026'})).status,200);
  assert.equal((await guest('/api/rooms/'+room+'/messages')).status,200);
  assert.equal((await guest('/api/invites/'+token+'/qr')).status,403);
  const qr=await owner('/api/invites/'+token+'/qr');
  assert.equal(qr.status,200);
  assert.match(qr.headers.get('content-type'),/^image\/svg\+xml/);
  assert.match(qr.result,/<svg/);
  const rotated=await owner('/api/rooms/'+room+'/access','PATCH',{rotate:true});
  assert.equal(rotated.status,200);
  assert.equal(rotated.result.locked,true);
  assert.notEqual(rotated.result.inviteUrl,access.result.inviteUrl);
  const newcomer=await demo(url,'mina');
  assert.equal((await newcomer('/api/rooms/'+room+'/join','POST',{})).status,403);
});

test('誰でも参加できる形式と、招待URLの再発行を扱える',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const owner=await demo(url,'aki');
  const guest=await demo(url,'mina');
  const created=await owner('/api/rooms','POST',{title:'公開の案内室',description:'',access:'open',visibility:'public'});
  const room=created.result.room;
  const first=(await owner('/api/rooms/'+room+'/access')).result;
  const token=new URL(first.inviteUrl).searchParams.get('invite');
  assert.equal((await guest('/api/rooms/'+room+'/join','POST')).status,200);
  const rotated=await owner('/api/rooms/'+room+'/access','PATCH',{access:'open',rotate:true});
  assert.notEqual(rotated.result.inviteUrl,first.inviteUrl);
  assert.equal((await guest('/api/invites/'+token)).status,404);
  assert.equal((await guest('/api/invites/'+new URL(rotated.result.inviteUrl).searchParams.get('invite'))).status,200);
  assert.equal((await guest('/api/rooms/'+room+'/access')).status,404);
});

test('パスワードの連続試行はユーザーと接続元の両方で制限される',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const owner=await demo(url,'aki');
  const guest=await demo(url,'nao');
  const {result:{room}}=await owner('/api/rooms','POST',{
    title:'試行制限',description:'',access:'password',password:'correct-password',visibility:'public'
  });
  let response;
  for (let attempt=0; attempt<11; attempt++) {
    response=await guest('/api/rooms/'+room+'/join','POST',{password:'wrong-password'});
  }
  assert.equal(response.status,429);
});

test('公開体験版の招待URLはdemo入口を維持する',async t=>{
  const {url,stop}=await fixture({poll:true});
  t.after(stop);
  const owner=await demo(url,'aki');
  const {result:{room}}=await owner('/api/rooms','POST',{title:'体験版の招待',description:'',access:'open'});
  const access=(await owner('/api/rooms/'+room+'/access')).result;
  assert.equal(new URL(access.inviteUrl).pathname,'/demo');
});

test('招待制グループの個人設定と運営権限は分離され、解散後は会話履歴を閲覧できる',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const owner=await demo(url,'aki');
  const guest=await demo(url,'nao');
  const outsider=await demo(url,'mina');
  const title='表示確認の招待制グループ';
  const {result:{room}}=await owner('/api/rooms','POST',{title});
  const path='/api/rooms/'+room;
  assert.equal((await outsider('/api/discover')).result.rooms.some(item=>item.id===room),false);
  assert.equal((await outsider(path+'/join','POST')).status,403);
  const {result:access}=await owner(path+'/access');
  assert.equal(access.visibility,'invite');
  const invitation='/api/invites/'+new URL(access.inviteUrl).searchParams.get('invite');
  assert.equal((await guest(invitation+'/join','POST',{})).status,200);
  assert.equal((await guest(path+'/access')).status,404);
  assert.equal((await guest(path+'/appearance/shared','PATCH',{wallpaper:'grid'})).status,403);
  assert.equal((await owner(path+'/appearance/shared','PATCH',{wallpaper:'evening-cloud',color:'moss'})).status,200);
  assert.equal((await guest(path+'/appearance','PATCH',{wallpaper:'moss-garden',color:'rose'})).status,200);
  assert.deepEqual((await owner(path+'/appearance')).result,{
    personal:{color:null,wallpaper:null},shared:{color:'moss',wallpaper:'evening-cloud'}
  });
  assert.deepEqual((await guest(path+'/appearance')).result,{
    personal:{color:'rose',wallpaper:'moss-garden'},shared:{color:'moss',wallpaper:'evening-cloud'}
  });
  assert.equal((await outsider(path+'/appearance')).status,404);
  assert.equal((await guest(path+'/messages','POST',{body:'履歴に残すメッセージ'})).status,201);
  assert.equal((await guest(path+'/close','POST',{confirmation:title})).status,404);
  assert.equal((await owner(path+'/close','POST',{confirmation:'別の名前'})).status,400);
  assert.equal((await owner(path+'/close','POST',{confirmation:title})).status,200);
  assert.equal((await outsider(invitation)).status,404);
  assert.equal((await outsider(path+'/join','POST')).status,403);
  assert.equal((await guest(path+'/messages','POST',{body:'解散後のメッセージ'})).status,409);
  assert.equal((await guest(path+'/tasks','POST',{title:'解散後のタスク'})).status,409);
  assert.equal((await owner(path+'/appearance/shared','PATCH',{wallpaper:'grid'})).status,409);
  assert.equal((await guest(path+'/appearance','PATCH',{wallpaper:null})).status,200);
  assert.match(JSON.stringify((await guest(path+'/messages')).result),/履歴に残すメッセージ/);
});
