import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../store.mjs';
import { makeLarkMedia } from '../lark-media.mjs';

const json = (value, status = 200) => new Response(JSON.stringify(value),{
  status,headers:{'Content-Type':'application/json'}
});

function configured(store, fetchImpl) {
  return makeLarkMedia({
    store,appId:'cli_test',appSecret:'private-secret',baseId:'base_test',tableId:'tbl_test',fetchImpl
  });
}

test('設定が揃わない場合は無効化し、通信も参照テーブル作成も行わない', t => {
  const store = new Store(':memory:','live');
  t.after(() => store.db.close());
  let calls = 0;
  const media = makeLarkMedia({
    store,appId:'cli_test',appSecret:'',baseId:'base_test',tableId:'tbl_test',
    fetchImpl:async () => { calls++; }
  });
  assert.equal(media,undefined);
  assert.equal(calls,0);
  assert.equal(store.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lark_media_refs'"),undefined);
});

test('Larkのリダイレクトを追跡せず添付処理を中止する', async t => {
  const store = new Store(':memory:','live');
  t.after(() => store.db.close());
  const fetchImpl = t.mock.fn(async (_url, options) => {
    assert.equal(options.redirect,'manual');
    return Response.redirect('https://example.invalid/',307);
  });
  const media = configured(store,fetchImpl);
  await assert.rejects(media.put(randomUUID(),Buffer.from('hello'),{name:'sample.txt',type:'text/plain'}),
    {status:502});
  assert.equal(fetchImpl.mock.callCount(),1);
});

test('素材をBase添付へ保存し、Range読取後にアプリ所有レコードだけを削除する', async t => {
  const store = new Store(':memory:','live');
  t.after(() => store.db.close());
  const id = randomUUID();
  const fileToken = 'box_media_token';
  const recordId = 'rec_owned_record';
  const extra = JSON.stringify({bitablePerm:{tableId:'tbl_test',rev:3}});
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({url:String(url),options});
    assert.equal(options.redirect,'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (String(url).endsWith('/auth/v3/tenant_access_token/internal')) {
      assert.deepEqual(JSON.parse(options.body),{app_id:'cli_test',app_secret:'private-secret'});
      return json({code:0,tenant_access_token:'tenant-private-token',expire:7200});
    }
    if (String(url).endsWith('/drive/v1/medias/upload_all')) {
      assert.equal(options.headers.Authorization,'Bearer tenant-private-token');
      assert.ok(options.body instanceof FormData);
      assert.equal(options.body.get('file_name'),'sample.txt');
      assert.equal(options.body.get('parent_type'),'bitable_file');
      assert.equal(options.body.get('parent_node'),'base_test');
      assert.equal(options.body.get('size'),'5');
      assert.equal(options.body.get('file').size,5);
      return json({code:0,data:{file_token:fileToken}});
    }
    if (String(url).includes('/records?client_token=')) {
      const endpoint = new URL(url);
      assert.match(endpoint.searchParams.get('client_token'),
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual(JSON.parse(options.body),{fields:{
        '添付ID':id,'ファイル':[{file_token:fileToken}]
      }});
      return json({code:0,data:{record:{record_id:recordId,fields:{
        'ファイル':[{file_token:fileToken,url:'https://open.larksuite.com/open-apis/drive/v1/medias/'+
          fileToken+'/download?extra='+encodeURIComponent(extra)}]
      }}}});
    }
    if (String(url).includes('/drive/v1/medias/'+fileToken+'/download')) {
      const endpoint = new URL(url);
      assert.equal(endpoint.searchParams.get('extra'),extra);
      assert.equal(options.headers.Authorization,'Bearer tenant-private-token');
      assert.equal(options.headers.Range,'bytes=1-3');
      return new Response(Uint8Array.from([2,3,4]),{status:206,headers:{
        'Content-Range':'bytes 1-3/5','Content-Length':'3'
      }});
    }
    if (String(url).endsWith('/records/batch_delete')) {
      assert.deepEqual(JSON.parse(options.body),{records:[recordId]});
      return json({code:0,data:{records:[{record_id:recordId,deleted:true}]}});
    }
    throw new Error('Unexpected mocked URL');
  };
  const media = configured(store,fetchImpl);
  assert.equal(media.maxBytes,20_000_000);

  await media.put(id,Buffer.from('hello'),{name:'sample.txt',type:'text/plain'});
  const ref = store.get('SELECT id,record_id,file_token,extra,state FROM lark_media_refs WHERE id=?',id);
  assert.equal(ref.id,id);
  assert.equal(ref.record_id,recordId);
  assert.equal(ref.file_token,fileToken);
  assert.equal(ref.extra,extra);
  assert.equal(ref.state,'ready');
  assert.deepEqual(store.all('PRAGMA table_info(lark_media_refs)').map(field => field.name),
    ['id','record_id','file_token','extra','client_token','state','created','updated']);

  const downloaded = await media.get(id,{range:'bytes=1-3'});
  assert.equal(downloaded.status,206);
  assert.equal(downloaded.contentRange,'bytes 1-3/5');
  assert.equal(downloaded.contentLength,3);
  assert.ok(downloaded.body instanceof ReadableStream);
  assert.deepEqual(new Uint8Array(await new Response(downloaded.body).arrayBuffer()),Uint8Array.from([2,3,4]));
  await assert.rejects(media.get(id,{range:'bytes=3-1'}),error => error.status === 416);

  await media.delete(id);
  assert.equal(store.get('SELECT 1 FROM lark_media_refs WHERE id=?',id),undefined);
  assert.equal(requests.filter(item => item.url.includes('/auth/v3/')).length,1);
  assert.equal(requests.some(item => item.options.method === 'DELETE'),false);
});

test('提供元障害は一般化した503となり、取得済み参照を失わない', async t => {
  const store = new Store(':memory:','live');
  t.after(() => store.db.close());
  const id = randomUUID();
  let step = 0;
  const media = configured(store,async url => {
    step++;
    if (String(url).endsWith('/auth/v3/tenant_access_token/internal')) {
      return json({code:0,tenant_access_token:'tenant-private-token',expire:7200});
    }
    if (String(url).endsWith('/drive/v1/medias/upload_all')) {
      return json({code:0,data:{file_token:'box_preserved_token'}});
    }
    return new Response(null,{status:503});
  });
  await assert.rejects(media.put(id,Buffer.from('hello'),{name:'sample.txt',type:'text/plain'}),error => {
    assert.equal(error.status,503);
    assert.doesNotMatch(error.message,new RegExp(id+'|box_preserved_token|tenant-private-token'));
    return true;
  });
  const ref = store.get('SELECT id,record_id,file_token,state FROM lark_media_refs WHERE id=?',id);
  assert.equal(ref.id,id);
  assert.equal(ref.record_id,null);
  assert.equal(ref.file_token,'box_preserved_token');
  assert.equal(ref.state,'pending');
  assert.equal(await media.get(id),null);
  assert.equal(step,3);
});

test('Base作成応答を失っても同じ冪等キーでrecord_idを回収してから削除する', async t => {
  const store = new Store(':memory:','live');
  t.after(() => store.db.close());
  const id = randomUUID();
  const createTokens = [];
  let createCalls = 0;
  const media = configured(store,async (url, options) => {
    const endpoint = String(url);
    if (endpoint.endsWith('/auth/v3/tenant_access_token/internal')) {
      return json({code:0,tenant_access_token:'tenant-private-token',expire:7200});
    }
    if (endpoint.endsWith('/drive/v1/medias/upload_all')) {
      return json({code:0,data:{file_token:'box_lost_answer'}});
    }
    if (endpoint.includes('/records?client_token=')) {
      createCalls++;
      createTokens.push(new URL(endpoint).searchParams.get('client_token'));
      assert.deepEqual(JSON.parse(options.body),{fields:{
        '添付ID':id,'ファイル':[{file_token:'box_lost_answer'}]
      }});
      if (createCalls === 1) throw new Error('simulated lost response');
      return json({code:0,data:{record:{record_id:'rec_recovered',fields:{}}}});
    }
    if (endpoint.endsWith('/records/batch_delete')) {
      assert.deepEqual(JSON.parse(options.body),{records:['rec_recovered']});
      return json({code:0,data:{records:[{record_id:'rec_recovered',deleted:true}]}});
    }
    throw new Error('Unexpected mocked URL');
  });

  await assert.rejects(media.put(id,Buffer.from('hello'),{name:'sample.txt',type:'text/plain'}),
    error => error.status === 503);
  let ref = store.get('SELECT record_id,file_token,client_token,state FROM lark_media_refs WHERE id=?',id);
  assert.equal(ref.record_id,null);
  assert.equal(ref.file_token,'box_lost_answer');
  assert.equal(ref.state,'pending');

  await media.delete(id);
  assert.equal(store.get('SELECT 1 FROM lark_media_refs WHERE id=?',id),undefined);
  assert.equal(createCalls,2);
  assert.equal(createTokens[0],ref.client_token);
  assert.equal(createTokens[1],ref.client_token);
});
