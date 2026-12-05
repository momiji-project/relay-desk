import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleMetadata, createLinkCards, postedLinks } from '../link-cards.mjs';
import { Store } from '../store.mjs';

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
