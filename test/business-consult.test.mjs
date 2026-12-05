import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';

function browser(url) {
  const jar=new Map();
  return async(route,method='GET',body)=>{
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if(method!=='GET') headers.Origin=url;
    if(body!==undefined) headers['Content-Type']='application/json';
    const response=await fetch(url+route,{method,headers,
      body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    for(const cookie of response.headers.getSetCookie()) {
      const [name,value]=cookie.split(';')[0].split('=');
      if(value) jar.set(name,value); else jar.delete(name);
    }
    return {status:response.status,result:await response.json()};
  };
}

test('グループの利用者メッセージから公式個別チャットへ安全に引用できる',async t=>{
  const {url,stop}=await fixture();
  t.after(stop);
  const operator=browser(url),aki=browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  assert.equal((await aki('/api/demo','POST',{id:'aki'})).status,200);
  const accounts=(await operator('/api/manage/accounts')).result.accounts;
  const account=accounts[0].id;
  const other=accounts[1].id;
  const root='/api/manage/accounts/'+account;
  const group=(await operator(root+'/groups','POST',{title:'個別相談の入口',description:'',visibility:'public'})).result.room;
  const otherGroup=(await operator('/api/manage/accounts/'+other+'/groups','POST',{
    title:'他窓口',description:'',visibility:'public'
  })).result.room;
  assert.equal((await aki('/api/rooms/'+group+'/join','POST')).status,200);
  assert.equal((await aki('/api/rooms/'+otherGroup+'/join','POST')).status,200);
  const longBody='個別に相談したい内容です。'+'a'.repeat(300);
  const source=(await aki('/api/rooms/'+group+'/messages','POST',{
    body:longBody,request:crypto.randomUUID()
  })).result.id;
  const foreign=(await aki('/api/rooms/'+otherGroup+'/messages','POST',{
    body:'他窓口のメッセージ',request:crypto.randomUUID()
  })).result.id;
  const consult=root+'/conversations/'+group+'/consult';
  const lead=await operator(consult,'POST',{message:source});
  assert.equal(lead.status,200);
  assert.equal(lead.result.title,'秋山 玲奈');
  assert.equal(lead.result.quote.room,group);
  assert.equal(lead.result.quote.mid,source);
  assert.equal(lead.result.quote.name,'秋山 玲奈');
  const excerpt=[...longBody.trim()].slice(0,240).join('');
  assert.equal(lead.result.quote.body,excerpt);
  assert.equal((await operator(consult,'POST',{message:source})).result.room,lead.result.room);
  assert.equal((await operator(consult,'POST',{message:foreign})).status,404);

  const official=(await operator(root+'/conversations/'+group,'POST',{body:'公式投稿'})).result.message.id;
  assert.equal((await operator(consult,'POST',{message:official})).status,404);
  const sent=await operator(root+'/conversations/'+lead.result.room,'POST',{
    body:'個別でお伺いします。',quote:{room:group,mid:source}
  });
  assert.equal(sent.status,201);
  assert.deepEqual(sent.result.message.quote,{room:group,mid:source,name:'秋山 玲奈',body:excerpt});
  const conversation=await operator(root+'/conversations/'+lead.result.room);
  const row=conversation.result.rows.find(item=>item.id===sent.result.message.id);
  assert.deepEqual(row.quote,{room:group,mid:source,name:'秋山 玲奈',body:excerpt});
  assert.equal((await operator(root+'/conversations/'+lead.result.room,'POST',{
    body:'不正な引用',quote:{room:otherGroup,mid:foreign}
  })).status,404);
  assert.equal((await operator(root+'/workflow','PATCH',{terms:[{term:'相談したい',scope:'direct'}]})).status,200);
  assert.equal((await operator(root+'/conversations/'+lead.result.room,'POST',{
    body:'引用にだけ禁止された表現があります',quote:{room:group,mid:source}
  })).status,400);
  assert.equal((await aki('/api/messages/'+source+'/delete','POST',{})).status,200);
  const afterDelete=await operator(root+'/conversations/'+lead.result.room);
  assert.deepEqual(afterDelete.result.rows.find(item=>item.id===sent.result.message.id).quote,
    {room:group,mid:source,name:'',body:'元の投稿は削除されました。'});
});
