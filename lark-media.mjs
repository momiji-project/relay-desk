import { randomUUID } from 'node:crypto';

const apiOrigin = 'https://open.larksuite.com';
const apiRoot = apiOrigin + '/open-apis';
const maxBytes = 20_000_000;
const tokenSafety = 60_000;
const reference = /^[A-Za-z0-9_-]{1,128}$/;
const mediaId = /^[\w-]{1,64}$/;
const rangePattern = /^bytes=(\d*)-(\d*)$/;

class LarkMediaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const problem = (status, message) => new LarkMediaError(status, message);

function configured(values) {
  return values.every(value => typeof value === 'string' && value.trim());
}

function checkedReference(value, label) {
  if (typeof value !== 'string' || !reference.test(value)) throw new Error(`Invalid ${label} configuration`);
  return value;
}

function checkedField(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`Invalid ${label} configuration`);
  }
  return value.trim();
}

function checkedId(value) {
  if (typeof value !== 'string' || !mediaId.test(value)) throw problem(400,'添付ファイルを確認してください。');
  return value;
}

function checkedRange(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw problem(416,'取得範囲を確認してください。');
  const match = value.match(rangePattern);
  if (!match || (!match[1] && !match[2])) throw problem(416,'取得範囲を確認してください。');
  if (match[1] && match[2] && BigInt(match[1]) > BigInt(match[2])) {
    throw problem(416,'取得範囲を確認してください。');
  }
  return value;
}

function checkedUpload(body, options) {
  const bytes = body instanceof Uint8Array ? body :
    body instanceof ArrayBuffer ? new Uint8Array(body) : null;
  if (!bytes || !bytes.byteLength || bytes.byteLength > maxBytes) {
    throw problem(413,'添付ファイルのサイズを確認してください。');
  }
  const name = typeof options?.name === 'string' ? options.name.trim() : '';
  const type = typeof options?.type === 'string' ? options.type.trim().toLowerCase() : '';
  if (!name || name.length > 120 || /[\u0000-\u001f\u007f/\\]/.test(name) ||
      !/^[\w.+-]+\/[\w.+-]+$/.test(type) || type.length > 100) {
    throw problem(400,'添付ファイルを確認してください。');
  }
  return {bytes,name,type};
}

function contentLength(response) {
  const raw = response.headers.get('content-length');
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function contentRange(response) {
  const value = response.headers.get('content-range');
  return value && /^bytes \d+-\d+\/(?:\d+|\*)$/.test(value) ? value : null;
}

function attachmentExtra(record, fileField) {
  const attachment = record?.fields?.[fileField]?.[0];
  if (!attachment || typeof attachment !== 'object') return null;
  if (typeof attachment.extra === 'string' && attachment.extra.length <= 4096) return attachment.extra;
  if (typeof attachment.url !== 'string' || attachment.url.length > 8192) return null;
  try {
    const url = new URL(attachment.url);
    if (url.origin !== apiOrigin) return null;
    const extra = url.searchParams.get('extra');
    return extra && extra.length <= 4096 ? extra : null;
  } catch {
    return null;
  }
}

export function makeLarkMedia({
  store, appId, appSecret, baseId, tableId,
  idField = '添付ID', fileField = 'ファイル', fetchImpl = globalThis.fetch
} = {}) {
  if (!configured([appId,appSecret,baseId,tableId])) return undefined;
  if (!store || !['get','run','transaction'].every(method => typeof store[method] === 'function')) {
    throw new Error('A SQL store is required for Lark media');
  }
  if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required for Lark media');
  appId = appId.trim();
  appSecret = appSecret.trim();
  baseId = checkedReference(baseId.trim(),'Base ID');
  tableId = checkedReference(tableId.trim(),'table ID');
  idField = checkedField(idField,'ID field');
  fileField = checkedField(fileField,'file field');

  store.run(`CREATE TABLE IF NOT EXISTS lark_media_refs (
    id TEXT PRIMARY KEY, record_id TEXT, file_token TEXT, extra TEXT,
    client_token TEXT NOT NULL, state TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL
  )`);

  let access = null;
  let tokenRequest = null;
  const activePuts = new Map();

  async function request(url, options, timeout) {
    try {
      return await fetchImpl(url,{
        ...options, redirect:'manual', signal:AbortSignal.timeout(timeout)
      });
    } catch {
      throw problem(503,'外部ストレージは一時的に利用できません。');
    }
  }

  async function json(response) {
    try { return await response.json(); }
    catch { throw problem(502,'外部ストレージから応答を取得できません。'); }
  }

  function accepted(response) {
    if (response.status === 429 || response.status >= 500) {
      throw problem(503,'外部ストレージは一時的に利用できません。');
    }
    if (!response.ok) throw problem(502,'外部ストレージから応答を取得できません。');
  }

  async function officialJson(url, options, timeout) {
    const response = await request(url,options,timeout);
    accepted(response);
    const value = await json(response);
    if (!value || value.code !== 0) throw problem(502,'外部ストレージから応答を取得できません。');
    return value;
  }

  async function tenantToken() {
    if (access && access.expires > Date.now()) return access.value;
    if (tokenRequest) return tokenRequest;
    tokenRequest = (async () => {
      const value = await officialJson(apiRoot+'/auth/v3/tenant_access_token/internal',{
        method:'POST', headers:{'Content-Type':'application/json; charset=utf-8'},
        body:JSON.stringify({app_id:appId,app_secret:appSecret})
      },8_000);
      if (typeof value.tenant_access_token !== 'string' || !value.tenant_access_token ||
          value.tenant_access_token.length > 4096) {
        throw problem(502,'外部ストレージから応答を取得できません。');
      }
      const lifetime = Number.isFinite(value.expire) && value.expire > 0 ? value.expire * 1000 : 3_600_000;
      access = {value:value.tenant_access_token,expires:Date.now()+Math.max(1_000,lifetime-tokenSafety)};
      return access.value;
    })().finally(() => { tokenRequest = null; });
    return tokenRequest;
  }

  const authorization = token => ({Authorization:'Bearer '+token});

  async function ensureRecord(id, ref, state = 'ready') {
    if (ref.record_id) return ref.record_id;
    if (!ref.file_token || typeof ref.client_token !== 'string') {
      throw problem(502,'外部ストレージから応答を取得できません。');
    }
    const token = await tenantToken();
    const created = await officialJson(apiRoot+'/bitable/v1/apps/'+encodeURIComponent(baseId)+
      '/tables/'+encodeURIComponent(tableId)+'/records?client_token='+encodeURIComponent(ref.client_token),{
        method:'POST',headers:{...authorization(token),'Content-Type':'application/json; charset=utf-8'},
        body:JSON.stringify({fields:{[idField]:id,[fileField]:[{file_token:ref.file_token}]}})
      },12_000);
    const record = created.data?.record;
    const recordId = record?.record_id || record?.id;
    if (typeof recordId !== 'string' || !reference.test(recordId)) {
      throw problem(502,'外部ストレージから応答を取得できません。');
    }
    store.run(`UPDATE lark_media_refs SET record_id=?,extra=?,state=?,updated=?
      WHERE id=?`,recordId,attachmentExtra(record,fileField),state,Date.now(),id);
    return recordId;
  }

  async function putOnce(id, body, options) {
    id = checkedId(id);
    const upload = checkedUpload(body,options);
    const now = Date.now();
    store.run(`INSERT OR IGNORE INTO lark_media_refs
      (id,record_id,file_token,extra,client_token,state,created,updated)
      VALUES (?,NULL,NULL,NULL,?,'pending',?,?)`,id,randomUUID(),now,now);
    let ref = store.get('SELECT * FROM lark_media_refs WHERE id=?',id);
    if (ref.state === 'ready') return;
    if (ref.state === 'cleanup') throw problem(409,'添付ファイルを利用できません。');

    if (!ref.file_token) {
      const token = await tenantToken();
      const form = new FormData();
      form.set('file_name',upload.name);
      form.set('parent_type','bitable_file');
      form.set('parent_node',baseId);
      form.set('size',String(upload.bytes.byteLength));
      form.set('file',new Blob([upload.bytes],{type:upload.type}),upload.name);
      const uploaded = await officialJson(apiRoot+'/drive/v1/medias/upload_all',{
        method:'POST',headers:authorization(token),body:form
      },20_000);
      const fileToken = uploaded.data?.file_token;
      if (typeof fileToken !== 'string' || !reference.test(fileToken)) {
        throw problem(502,'外部ストレージから応答を取得できません。');
      }
      store.run(`UPDATE lark_media_refs SET file_token=?,updated=?
        WHERE id=? AND state='pending'`,fileToken,Date.now(),id);
      ref = store.get('SELECT * FROM lark_media_refs WHERE id=?',id);
    }

    if (!ref.record_id) await ensureRecord(id,ref);
  }

  function put(id, body, options) {
    const existing = activePuts.get(id);
    if (existing) return existing;
    const pending = putOnce(id,body,options).finally(() => activePuts.delete(id));
    activePuts.set(id,pending);
    return pending;
  }

  async function get(id, {range} = {}) {
    id = checkedId(id);
    range = checkedRange(range);
    const ref = store.get(`SELECT file_token,extra FROM lark_media_refs
      WHERE id=? AND state='ready' AND record_id IS NOT NULL`,id);
    if (!ref) return null;
    const token = await tenantToken();
    const url = new URL(apiRoot+'/drive/v1/medias/'+encodeURIComponent(ref.file_token)+'/download');
    if (ref.extra) url.searchParams.set('extra',ref.extra);
    const headers = authorization(token);
    if (range) headers.Range = range;
    const response = await request(url.href,{method:'GET',headers},15_000);
    if (response.status === 404) return null;
    accepted(response);
    if (![200,206].includes(response.status) || !response.body) {
      throw problem(502,'外部ストレージから応答を取得できません。');
    }
    return {
      body:response.body, contentRange:contentRange(response),
      contentLength:contentLength(response), status:response.status
    };
  }

  async function remove(id) {
    id = checkedId(id);
    const active = activePuts.get(id);
    if (active) {
      try { await active; } catch { /* The preserved reference still enters cleanup. */ }
    }
    let ref = store.get('SELECT record_id,file_token,client_token FROM lark_media_refs WHERE id=?',id);
    if (!ref) return;
    store.run("UPDATE lark_media_refs SET state='cleanup',updated=? WHERE id=?",Date.now(),id);
    ref = store.get('SELECT record_id,file_token,client_token FROM lark_media_refs WHERE id=?',id);
    if (!ref.record_id && ref.file_token) {
      await ensureRecord(id,ref,'cleanup');
      ref = store.get('SELECT record_id,file_token,client_token FROM lark_media_refs WHERE id=?',id);
    }
    if (!ref.record_id) {
      store.run('DELETE FROM lark_media_refs WHERE id=? AND record_id IS NULL',id);
      return;
    }
    if (!reference.test(ref.record_id)) throw problem(502,'外部ストレージから応答を取得できません。');
    const token = await tenantToken();
    await officialJson(apiRoot+'/bitable/v1/apps/'+encodeURIComponent(baseId)+
      '/tables/'+encodeURIComponent(tableId)+'/records/batch_delete',{
        method:'POST',headers:{...authorization(token),'Content-Type':'application/json; charset=utf-8'},
        body:JSON.stringify({records:[ref.record_id]})
      },12_000);
    store.run("DELETE FROM lark_media_refs WHERE id=? AND state='cleanup'",id);
  }

  return {maxBytes,put,get,delete:remove};
}
