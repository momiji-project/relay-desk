import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './support.mjs';
import { stickerCharacters, stickerScenes } from '../public/stickers.js';

function session(origin) {
  const jar = new Map();
  return async (path,method='GET',data)=>{
    const response=await fetch(origin+path,{method,headers:{Origin:origin,'Content-Type':'application/json',
      cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')},body:data===undefined?undefined:JSON.stringify(data)});
    for (const value of response.headers.getSetCookie()) {
      const [key,cookie]=value.split(';')[0].split('=');
      if (cookie) jar.set(key,cookie);
      else jar.delete(key);
    }
    return {status:response.status,data:await response.json()};
  };
}

test('スタンプのお気に入りと最近送った50種はアカウントごとに保持する',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const owner=session(url),secondDevice=session(url),other=session(url),business=session(url),unsigned=session(url);
  for (const [request,id] of [[owner,'aki'],[secondDevice,'aki'],[other,'nao']]) {
    assert.equal((await request('/api/demo','POST',{id})).status,200);
  }
  assert.equal((await business('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const choices=stickerCharacters.slice(0,2).flatMap(character=>stickerScenes.map(scene=>character.id+':'+scene.id)).slice(0,51);
  const favorite=choices[0];
  const memberRoute='/api/sticker-preferences';
  const businessRoute='/api/manage/sticker-preferences';
  assert.equal((await unsigned(memberRoute)).status,401);
  assert.equal((await owner(memberRoute,'PATCH',{id:'not-a-sticker',favorite:true})).status,400);
  assert.equal((await owner(memberRoute,'PATCH',{id:favorite,favorite:true})).status,200);
  assert.deepEqual((await secondDevice(memberRoute)).data.favorites,[favorite]);
  assert.deepEqual((await other(memberRoute)).data.favorites,[]);
  assert.deepEqual((await business(businessRoute)).data.favorites,[]);

  const room=(await owner('/api/inbox')).data.find(item=>item.title==='全社連絡').id;
  const messages='/api/rooms/'+room+'/messages';
  const first={stickerId:favorite,request:crypto.randomUUID()};
  assert.equal((await owner(messages,'POST',first)).status,201);
  for (const stickerId of choices.slice(1)) {
    assert.equal((await owner(messages,'POST',{stickerId,request:crypto.randomUUID()})).status,201);
  }
  assert.equal((await owner(messages,'POST',first)).status,200);
  assert.deepEqual((await secondDevice(memberRoute)).data.recent,choices.slice(1).reverse());
  assert.equal((await owner(messages,'POST',{stickerId:favorite,request:crypto.randomUUID()})).status,201);
  const recent=(await secondDevice(memberRoute)).data.recent;
  assert.equal(recent.length,50);
  assert.equal(recent[0],favorite);

  const account=(await business('/api/manage/accounts')).data.accounts[0].id;
  const official=(await other('/api/official-accounts/'+account+'/contact','POST',{})).data.room;
  const thread='/api/manage/accounts/'+account+'/conversations/'+official;
  assert.equal((await business(thread,'POST',{stickerId:choices[1],request:crypto.randomUUID()})).status,201);
  assert.deepEqual((await business(businessRoute)).data.recent,[choices[1]]);
  assert.deepEqual((await other(memberRoute)).data.recent,[]);
  assert.equal((await secondDevice(memberRoute,'PATCH',{id:favorite,favorite:false})).status,200);
  assert.deepEqual((await owner(memberRoute)).data.favorites,[]);
});
