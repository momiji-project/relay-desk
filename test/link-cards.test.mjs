import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleMetadata, createLinkCards, postedLinks } from '../link-cards.mjs';
import { Store } from '../store.mjs';

const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

function roomWithLinks(store,links) {
  store.seed();
  const room=store.get("SELECT id FROM rooms WHERE kind='room' LIMIT 1").id;
  return {room,rows:links.map((body,index)=>{
    store.run('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?)',room,'aki',body,index+100);
    return store.get('SELECT max(id) AS id FROM messages').id;
  })};
}

async function thumbnail(cards,room,mid,{uid='aki',authorized=()=>true}={}) {
  let status=0,body,headers;
  const requireThat=(condition,code,message)=>{
    if (!condition) throw Object.assign(new Error(message),{status:code});
  };
  try {
    await cards.extension.raw({
      path:'/api/rooms/'+room+'/link-thumbnail/'+mid,
      url:new URL('https://towanote.test/api/rooms/'+room+'/link-thumbnail/'+mid),method:'GET',
      user:{id:uid},requireThat,stillAuthorized:authorized,
      res:{writeHead(code,value) { status=code;headers=value;return {end(valueBody) {body=valueBody;}}; }}
    });
  } catch (error) { status=error.status || 500; }
  return {status,body,headers};
}

test('リンク単体と本文リンクを判別し、記事一覧へ公式配信も時系列で含める',()=>{
  const store=new Store(':memory:','demo');
  try {
    store.seed();
    const cards=createLinkCards({store});
    const group=store.get("SELECT id FROM rooms WHERE kind='room' LIMIT 1").id;
    const items=['https://example.test/older','本文つき https://example.test/inline'];
    for (const [index,text] of items.entries()) store.run('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?)',group,'aki',text,index+1);
    const page=cards.list(group);
    assert.deepEqual(page.items.slice(0,2).map(item=>item.url),['https://example.test/inline','https://example.test/older']);
    const rows=items.map((body,id)=>({body,id,at:id}));
    cards.extension.decorate({result:{rows}});
    assert.equal(rows[0].linkCard.url,items[0]);
    assert.equal(rows[1].linkCard,undefined);
    const [official]=postedLinks({id:1,body:'公式配信',at:1},{url:'https://example.test/official',label:'記事',image:'file'});
    assert.equal(official.image,'file');
    assert.equal(official.title,'記事');
  } finally{store.db.close();}
});

test('記事メタデータは認めた画像ホストへのHTTPSに限定する',()=>{
  const publisher={page:'https://note.com/official/n/nabc123',hosts:new Set(['assets.st-note.com'])};
  const good='<meta content="案内 &amp; 作品" property="og:title"><meta property="og:image" content="https://assets.st-note.com/p.png">';
  assert.deepEqual(articleMetadata(good,publisher),{title:'案内 & 作品',image:'https://assets.st-note.com/p.png'});
  const wrong='<meta property="og:image" content="https://example.test/outside.png">';
  assert.equal(articleMetadata(wrong,publisher).image,'');
});

test('同時に見える複数記事を直列取得し、大きい本文はheadだけで判定する',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  const links=['https://note.com/official/n/nabc123','https://codoc.jp/sites/official/item'];
  const {room,rows}=roomWithLinks(store,links);
  let clock=1_000,active=0,maximum=0;
  const calls=[];
  const pages=new Map([
    [links[0],['最初の記事','https://assets.st-note.com/first.png']],
    [links[1],['次の記事','https://cdn.codoc.jp/second.png']]
  ]);
  const fetchPage=async (url,options)=>{
    assert.equal(options.redirect,'manual');
    assert.equal(options.signal.aborted,false);
    calls.push({url,time:clock});
    maximum=Math.max(maximum,++active);
    await Promise.resolve();
    active--;
    if (pages.has(url)) {
      const [title,image]=pages.get(url);
      const head='<head><meta property="og:title" content="'+title+'"><meta property="og:image" content="'+image+'"></head>';
      return new Response(head+'x'.repeat(300_000),{headers:{'Content-Type':'text/html','Content-Length':'300100'}});
    }
    return new Response(pixel,{headers:{'Content-Type':'image/png','Content-Length':String(pixel.length)}});
  };
  const cards=createLinkCards({store,fetchPage,now:()=>clock,wait:async ms=>{clock+=ms;}});
  const results=await Promise.all(rows.map(mid=>thumbnail(cards,room,mid)));
  assert.deepEqual(results.map(result=>result.status),[200,200]);
  assert.ok(results.every(result=>Buffer.from(result.body).equals(pixel)));
  assert.equal(maximum,1);
  assert.deepEqual(calls.map(call=>call.time),[1_000,5_500,10_000,14_500]);
  assert.deepEqual(calls.map(call=>call.url),[
    links[0],pages.get(links[0])[1],links[1],pages.get(links[1])[1]
  ]);
  assert.equal(store.get('SELECT image FROM link_previews WHERE url=?',links[0]).image,pages.get(links[0])[1]);
});

test('待機中に権限を失った要求は次の外部取得前に終了する',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  const link='https://note.com/official/n/nabc123';
  const {room,rows}=roomWithLinks(store,[link]);
  let clock=1_000,allowed=true;
  const calls=[];
  const cards=createLinkCards({
    store,now:()=>clock,
    wait:async ms=>{clock+=ms;allowed=false;},
    fetchPage:async url=>{
      calls.push(url);
      return new Response('<head><meta property="og:image" content="https://assets.st-note.com/first.png"></head>',
        {headers:{'Content-Type':'text/html'}});
    }
  });
  assert.equal((await thumbnail(cards,room,rows[0],{authorized:()=>allowed})).status,404);
  assert.deepEqual(calls,[link]);
});

test('提供元の拒否は永続停止し、再生成後も自動取得しない',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  const link='https://codoc.jp/sites/official/item';
  const {room,rows}=roomWithLinks(store,[link]);
  let calls=0;
  const denied=createLinkCards({store,fetchPage:async()=>{
    calls++;
    return {status:429,body:{async cancel() { throw new Error('synthetic cancellation failure'); }}};
  }});
  assert.equal((await thumbnail(denied,room,rows[0])).status,404);
  assert.equal(calls,1);
  assert.deepEqual({...store.get('SELECT provider,status FROM link_preview_stops')},{provider:'codoc.jp',status:429});
  const recreated=createLinkCards({store,fetchPage:async()=>{calls++;throw new Error('must remain stopped');}});
  assert.equal((await thumbnail(recreated,room,rows[0])).status,404);
  assert.equal(calls,1);
});

test('同じURLを待つ認可確認を64件までに制限する',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  const link='https://note.com/official/n/nabc123';
  const {room,rows}=roomWithLinks(store,[link]);
  let release,started,calls=0;
  const waiting=new Promise(resolve=>{started=resolve;});
  const blocked=new Promise(resolve=>{release=resolve;});
  const cards=createLinkCards({
    store,
    wait:async()=>{started();await blocked;},
    fetchPage:async url=>{
      calls++;
      return url===link ?
        new Response('<head><meta property="og:image" content="https://assets.st-note.com/first.png"></head>',
          {headers:{'Content-Type':'text/html'}}) :
        new Response(pixel,{headers:{'Content-Type':'image/png'}});
    }
  });
  const requests=[thumbnail(cards,room,rows[0])];
  await waiting;
  for (let index=0;index<64;index++) requests.push(thumbnail(cards,room,rows[0],{authorized:()=>true}));
  assert.equal((await requests.at(-1)).status,404);
  release();
  assert.ok((await Promise.all(requests.slice(0,-1))).every(result=>result.status===200));
  assert.equal(calls,2);
});

test('25件目の取得時刻からクールダウンし、経過後に件数を再開する',async t=>{
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  const links=['https://note.com/official/n/nabc123','https://codoc.jp/sites/official/item'];
  const {room,rows}=roomWithLinks(store,links);
  let clock=1_000,calls=0;
  const fetchPage=async url=>{
    calls++;
    const image=url.includes('note.com')?'https://assets.st-note.com/first.png':'https://cdn.codoc.jp/second.png';
    return url.endsWith('.png') ? new Response(pixel,{headers:{'Content-Type':'image/png'}}) :
      new Response('<head><meta property="og:image" content="'+image+'"></head>',{headers:{'Content-Type':'text/html'}});
  };
  const options={store,fetchPage,now:()=>clock,wait:async ms=>{clock+=ms;},requestInterval:10,batchLimit:2,batchCooldown:900};
  const first=createLinkCards(options);
  assert.equal((await thumbnail(first,room,rows[0])).status,200);
  assert.equal(calls,2);
  const state=store.get('SELECT next,count FROM link_preview_transport WHERE id=1');
  assert.deepEqual({...state},{next:1_910,count:2});
  assert.equal((await thumbnail(first,room,rows[1])).status,404);
  assert.equal(calls,2);
  clock=state.next;
  const restarted=createLinkCards(options);
  assert.equal((await thumbnail(restarted,room,rows[1])).status,200);
  assert.equal(calls,4);
});
