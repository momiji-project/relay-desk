import { randomUUID } from 'node:crypto';
import { createBusinessReads } from './business-reads.mjs';
import { canonicalAttachmentType, attachmentFormatMessage } from './public/attachment-formats.js';
import { validAttachmentBody } from './attachment-documents.mjs';
import {
  attachmentPreviewLifetime, attachmentPreviewMaxBytes, inspectAttachmentPreview
} from './attachment-preview.mjs';

const minute = 60_000;
const maxUpload = 20_000_000;
const maxStoredPreviews = 4096;
const ids = /^[\w-]{1,64}$/;
const fileIds = /^[0-9a-f-]{36}$/;

const schema = [
  `CREATE TABLE IF NOT EXISTS room_notes (
    room TEXT NOT NULL REFERENCES rooms(id), uid TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(room,uid)
  )`,
  `CREATE TABLE IF NOT EXISTS room_tasks (
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), creator TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, updated INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS room_tasks_by_room ON room_tasks(room,at)',
  `CREATE TABLE IF NOT EXISTS community_attachments (
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), uid TEXT NOT NULL REFERENCES users(id),
    mid INTEGER REFERENCES messages(id), name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL,
    at INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0, purge_after INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS community_attachments_room_mid ON community_attachments(room,mid)',
  'CREATE INDEX IF NOT EXISTS community_attachments_purge ON community_attachments(purge_after)',
  `CREATE TABLE IF NOT EXISTS community_attachment_previews (
    attachment TEXT PRIMARY KEY REFERENCES community_attachments(id) ON DELETE CASCADE,
    jpeg BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, expires INTEGER NOT NULL,
    CHECK(length(jpeg)<=8192)
  )`,
  'CREATE INDEX IF NOT EXISTS community_attachment_previews_expiry ON community_attachment_previews(expires)',
  `CREATE TABLE IF NOT EXISTS community_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id),
    mid INTEGER NOT NULL REFERENCES messages(id), url TEXT NOT NULL, UNIQUE(mid,url)
  )`,
  'CREATE INDEX IF NOT EXISTS community_links_room_id ON community_links(room,id)',
  `CREATE TABLE IF NOT EXISTS community_mentions (
    mid INTEGER NOT NULL REFERENCES messages(id), uid TEXT NOT NULL REFERENCES users(id), PRIMARY KEY(mid,uid)
  )`,
  `CREATE TABLE IF NOT EXISTS room_articles (
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id),
    title TEXT NOT NULL, url TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(room,url)
  )`
];

function roomMember(store, room, uid) {
  return store.get('SELECT r.kind,r.owner FROM members x JOIN rooms r ON r.id=x.room WHERE x.room=? AND x.uid=?',room,uid);
}

function cleanText(value, limit, requireThat, allowEmpty = false) {
  requireThat(typeof value === 'string',400,'入力内容を確認してください。');
  const body = value.trim();
  requireThat(body.length <= limit && (allowEmpty || body.length > 0) && !body.includes(String.fromCharCode(0)),
    400,`${limit}文字以内で入力してください。`);
  return body;
}
function linksIn(message) {
  const links = new Set();
  for (const match of message.matchAll(/https?:\/\/[^\s<>「」『』【】、。]+/giu)) {
    const value = match[0].replace(/[)\]!?.,;]+$/u,'');
    if (value.length > 2048) continue;
    try {
      const url = new URL(value);
      if (['https:','http:'].includes(url.protocol) && !url.username && !url.password) links.add(url.href);
    } catch { /* Malformed text stays in the message. */ }
    if (links.size >= 12) break;
  }
  return links;
}
function setLinks(store,room,mid,body) {
  store.run('DELETE FROM community_links WHERE mid=?',mid);
  for (const url of linksIn(body)) store.run('INSERT INTO community_links(room,mid,url) VALUES (?,?,?)',room,mid,url);
}
function cleanName(encoded) {
  try {
    const decoded = decodeURIComponent(encoded || '').normalize('NFC');
    const filename = decoded.replaceAll(String.fromCharCode(92),'/').split('/').at(-1);
    const cleaned = filename.replace(/\p{C}/gu,'').trim();
    const characters = Array.from(cleaned);
    if (characters.length<=120) return cleaned;
    const extension = cleaned.match(/\.[A-Za-z0-9]{1,10}$/u)?.[0] || '';
    return characters.slice(0,120-extension.length).join('')+extension;
  } catch { return ''; }
}
function tokenized(value, pattern, max, requireThat) {
  if (value === undefined) return [];
  requireThat(Array.isArray(value) && value.length <= max && value.every(id=>typeof id==='string' && pattern.test(id)),
    400,'添付またはメンションを確認してください。');
  return [...new Set(value)];
}
function byteRange(value,size,requireThat) {
  if (value===undefined) return null;
  const match = String(value).match(/^bytes=(\d{0,9})-(\d{0,9})$/);
  requireThat(match && (match[1] || match[2]),416,'この範囲は取得できません。');
  const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
  requireThat(start>=0 && start<=end && end<size,416,'この範囲は取得できません。');
  return {start,end,header:`bytes=${start}-${end}`};
}
export function createCommunity(store, {media, demo = false, baseUrl, articleHosts = '', now = Date.now,
  uploadReadTimeoutMs = 120_000, uploadReadIdleMs = 20_000} = {}) {
  for (const statement of schema) store.run(statement);
  const businessReads=createBusinessReads({store});
  const allowedBytes = media ? Math.min(media.maxBytes || maxUpload,maxUpload) : 0;
  let activeUploads = 0;
  let activePreviewWrites = 0;
  const publisherHosts = new Set(['codoc.jp','www.codoc.jp', ...articleHosts.toLowerCase().split(',').map(host=>host.trim()).filter(Boolean)]);
  const version = 'community-links-v1';
  if (!store.get('SELECT 1 FROM metadata WHERE key=?',version)) {
    store.transaction(() => {
      const prior = store.all(`SELECT id,room,body FROM messages WHERE deleted IS NULL
        AND (body LIKE '%http://%' OR body LIKE '%https://%') ORDER BY id DESC LIMIT 500`);
      for (const item of prior) setLinks(store,item.room,item.id,item.body);
      store.run('INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)',version,'1');
    });
  }

  async function sweep() {
    store.run('DELETE FROM community_attachment_previews WHERE expires<=?',now());
    if (!media) return;
    const expired = store.all(`SELECT id FROM community_attachments WHERE purge_after IS NOT NULL
      AND purge_after <= ? ORDER BY purge_after LIMIT 10`,now());
    for (const row of expired) {
      try {
        await media.delete(row.id);
        store.run('DELETE FROM community_attachments WHERE id=? AND purge_after IS NOT NULL AND purge_after<=?',row.id,now());
      } catch {
        // A later sweep retries; this row is already hidden.
      }
    }
  }

  async function upload(room,context) {
    context.requireThat(activeUploads<2,429,'添付の処理が混み合っています。少し待ってからお試しください。');
    activeUploads++;
    try { return await uploadOne(room,context); }
    finally { activeUploads--; }
  }
  async function uploadBody(req,requireThat,{maxBytes=allowedBytes,
    tooLarge='添付ファイルの上限を超えています。',readTimeout=uploadReadTimeoutMs,
    readIdle=uploadReadIdleMs}={}) {
    let size = 0;
    const chunks = [];
    if (!req.iterator && typeof req.body?.getReader==='function') {
      const reader=req.body.getReader();
      const deadline=Date.now()+readTimeout;
      let finished=false;
      try {
        while(true) {
          const wait=Math.min(readIdle,deadline-Date.now());
          requireThat(wait>0,408,'添付の送信に時間がかかっています。もう一度お試しください。');
          const timedOut={};
          let timer;
          const read=reader.read();
          let next;
          try {
            next=await Promise.race([
              read,
              new Promise(resolve=>{timer=setTimeout(()=>resolve(timedOut),wait);})
            ]);
          } finally { clearTimeout(timer); }
          requireThat(next!==timedOut,408,'添付の送信に時間がかかっています。もう一度お試しください。');
          if(next.done) {
            finished=true;
            reader.releaseLock();
            break;
          }
          const part=next.value;
          size+=part.byteLength;
          requireThat(size<=maxBytes,413,tooLarge);
          chunks.push(Buffer.from(part.buffer,part.byteOffset,part.byteLength));
        }
      } finally {
        if(!finished) void reader.cancel().catch(()=>{});
      }
      return {size,body:Buffer.concat(chunks)};
    }
    for await (const part of (req.iterator ? req.iterator({destroyOnReturn:false}) : req.body || [])) {
      size += part.length;
      requireThat(size <= maxBytes,413,tooLarge);
      chunks.push(part);
    }
    return {size,body:Buffer.concat(chunks)};
  }
  async function uploadOne(room,{req,res,user,json,requireThat,stillAuthorized}) {
    const uid = user.id;
    requireThat(roomMember(store,room,uid),404,'この会話は表示できません。');
    requireThat(media,503,'この環境では添付を利用できません。');
    const name = cleanName(req.headers['x-file-name']);
    requireThat(name,400,'ファイル名を確認してください。');
    const type = canonicalAttachmentType(name,req.headers['content-type']);
    requireThat(type,415,attachmentFormatMessage);
    requireThat(!(Number(req.headers['content-length']) > allowedBytes),413,'添付ファイルの上限を超えています。');
    const {size,body}=await uploadBody(req,requireThat);
    requireThat(stillAuthorized(),401,'サインインしてください。');
    requireThat(roomMember(store,room,uid),404,'この会話は表示できません。');
    requireThat(size && validAttachmentBody(type,body),415,'ファイルの内容を確認してください。');
    const id = randomUUID();
    const at = now();
    store.transaction(() => {
      const quota = store.get(`SELECT coalesce(sum(size),0) AS total,
        coalesce(sum(CASE WHEN uid=? THEN size ELSE 0 END),0) AS personal,
        coalesce(sum(CASE WHEN uid=? AND mid IS NULL THEN 1 ELSE 0 END),0) AS pending
        FROM community_attachments`,uid,uid);
      requireThat(quota.total + size <= (media.totalBytes || 1024 * 1024 * 1024) &&
        quota.personal + size <= 60 * 1024 * 1024 && quota.pending < 8,409,'添付の保存上限に達しました。');
      store.run(`INSERT INTO community_attachments(id,room,uid,name,type,size,at,purge_after)
        VALUES (?,?,?,?,?,?,?,?)`,id,room,uid,name,type,size,at,at+25*minute);
    });
    let successful = false;
    try {
      await media.put(id,body,{name,type});
      requireThat(stillAuthorized(),401,'サインインしてください。');
      requireThat(roomMember(store,room,uid),404,'この会話は表示できません。');
      store.run('UPDATE community_attachments SET ready=1 WHERE id=?',id);
      successful = true;
      json(res,201,{id,name,type,size});
    } finally {
      if (!successful) {
        store.run('UPDATE community_attachments SET purge_after=? WHERE id=?',now(),id);
      }
    }
  }
  async function serveAttachment(room,id,context,{memberScoped=false}={}) {
    const {method,req,res,user,requireThat,stillAuthorized} = context;
    const where = memberScoped ? `SELECT a.id,a.room,a.name,a.type,a.size FROM community_attachments a
      JOIN messages m ON m.id=a.mid AND m.deleted IS NULL
      JOIN members x ON x.room=a.room AND x.uid=?
      WHERE a.id=? AND a.ready=1 AND a.purge_after IS NULL` :
      `SELECT a.id,a.room,a.name,a.type,a.size FROM community_attachments a
      JOIN messages m ON m.id=a.mid AND m.deleted IS NULL
      WHERE a.id=? AND a.room=? AND a.ready=1 AND a.purge_after IS NULL`;
    const lookup = () => memberScoped ? store.get(where,user.id,id) : store.get(where,id,room);
    const item = lookup();
    requireThat(item && media && stillAuthorized(),404,'添付を表示できません。');
    const range = method==='GET' ? byteRange(req.headers.range,item.size,requireThat) : null;
    const object = method==='GET' ? await media.get(item.id,{range:range?.header}) : undefined;
    const permitted = stillAuthorized() && lookup();
    if (!permitted) await object?.body?.cancel?.().catch(()=>{});
    requireThat(permitted && (method === 'HEAD' || object),404,'添付を表示できません。');
    let body = object?.body || object;
    let partial;
    if (range && Buffer.isBuffer(object)) {
      body = object.subarray(range.start,range.end+1);
      partial = true;
    } else if (object?.status===206) {
      const correct = range && object.contentRange===`bytes ${range.start}-${range.end}/${item.size}`;
      if (!correct) await object.body?.cancel?.().catch(()=>{});
      requireThat(correct,502,'添付の範囲を取得できませんでした。');
      partial = true;
    }
    const filename = encodeURIComponent(item.name).replace(/[()!*\x27]/g,c=>'%'+c.charCodeAt(0).toString(16));
    const disposition = /^(?:image|video)\//.test(item.type) ? 'inline' : 'attachment';
    const partialHeaders = partial ? {
      'Accept-Ranges':'bytes','Content-Range':`bytes ${range.start}-${range.end}/${item.size}`
    } : {};
    res.writeHead(partial ? 206 : 200,{
      'Content-Type':item.type, 'Content-Length':String(partial ? range.end-range.start+1 : item.size),
      'Content-Disposition':disposition+'; filename*=UTF-8'+String.fromCharCode(39,39)+filename,
      'Cache-Control':'private, no-store', 'Cross-Origin-Resource-Policy':'same-origin',
      'X-Content-Type-Options':'nosniff',...partialHeaders
    }).end(body);
  }
  function previewReadLookup(room,id,uid,memberScoped,stamp) {
    const where = memberScoped ? `SELECT p.jpeg FROM community_attachment_previews p
      JOIN community_attachments a ON a.id=p.attachment
      JOIN messages m ON m.id=a.mid AND m.room=a.room AND m.deleted IS NULL
      JOIN members x ON x.room=a.room AND x.uid=?
      WHERE a.id=? AND a.ready=1 AND a.purge_after IS NULL AND p.expires>? AND m.at>?` :
      `SELECT p.jpeg FROM community_attachment_previews p
      JOIN community_attachments a ON a.id=p.attachment
      JOIN messages m ON m.id=a.mid AND m.room=a.room AND m.deleted IS NULL
      WHERE a.id=? AND a.room=? AND a.ready=1 AND a.purge_after IS NULL AND p.expires>? AND m.at>?`;
    const oldest = stamp - attachmentPreviewLifetime;
    return memberScoped ? store.get(where,uid,id,stamp,oldest) : store.get(where,id,room,stamp,oldest);
  }
  function previewWriteLookup(room,id,uid,memberScoped,stamp) {
    const where = memberScoped ? `SELECT a.id,a.type,a.mid,a.purge_after,m.at AS posted_at
      FROM community_attachments a
      LEFT JOIN messages m ON m.id=a.mid AND m.room=a.room
      JOIN members x ON x.room=a.room AND x.uid=?
      WHERE a.id=? AND a.uid=? AND a.ready=1 AND
        ((a.mid IS NULL AND a.purge_after>?) OR
         (a.mid IS NOT NULL AND a.purge_after IS NULL AND m.deleted IS NULL))` :
      `SELECT a.id,a.type,a.mid,a.purge_after,m.at AS posted_at
      FROM community_attachments a LEFT JOIN messages m ON m.id=a.mid AND m.room=a.room
      WHERE a.id=? AND a.room=? AND a.uid=? AND a.ready=1 AND
        ((a.mid IS NULL AND a.purge_after>?) OR
         (a.mid IS NOT NULL AND a.purge_after IS NULL AND m.deleted IS NULL))`;
    return memberScoped ? store.get(where,uid,id,uid,stamp) : store.get(where,id,room,uid,stamp);
  }
  async function servePreview(room,id,{res,user,requireThat,stillAuthorized},{memberScoped=false}={}) {
    const stamp=now();
    const item=previewReadLookup(room,id,user?.id,memberScoped,stamp);
    requireThat(item && media && stillAuthorized(),404,'プレビューを表示できません。');
    const body=Buffer.from(item.jpeg);
    res.writeHead(200,{
      'Content-Type':'image/jpeg','Content-Length':String(body.length),
      'Cache-Control':'private, no-store','Vary':'Cookie',
      'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'
    }).end(body);
  }
  async function writePreview(room,id,context,{memberScoped=false}={}) {
    const {req,res,user,json,requireThat,stillAuthorized}=context;
    requireThat(activePreviewWrites<8,429,'プレビューの処理が混み合っています。少し待ってからお試しください。');
    const initial=previewWriteLookup(room,id,user.id,memberScoped,now());
    requireThat(initial && media && /^(?:image|video)\//.test(initial.type) && stillAuthorized(),
      404,'プレビューを登録できません。');
    requireThat(req.headers['content-type']?.split(';',1)[0]==='image/jpeg',415,
      'プレビューはJPEG形式で送信してください。');
    requireThat(!(Number(req.headers['content-length'])>attachmentPreviewMaxBytes),413,
      'プレビューの容量は8KB以内にしてください。');
    activePreviewWrites++;
    try {
      const {size,body}=await uploadBody(req,requireThat,{
        maxBytes:attachmentPreviewMaxBytes,tooLarge:'プレビューの容量は8KB以内にしてください。',
        readTimeout:Math.min(uploadReadTimeoutMs,30_000),readIdle:Math.min(uploadReadIdleMs,10_000)
      });
      const dimensions=size&&inspectAttachmentPreview(body);
      requireThat(dimensions,415,'プレビュー画像の内容を確認してください。');
      let created=false;
      let expires;
      store.transaction(()=>{
        const stamp=now();
        requireThat(stillAuthorized(),401,'サインインしてください。');
        const current=previewWriteLookup(room,id,user.id,memberScoped,stamp);
        requireThat(current && /^(?:image|video)\//.test(current.type),404,'プレビューを登録できません。');
        expires=current.mid===null ? current.purge_after : current.posted_at+attachmentPreviewLifetime;
        requireThat(Number.isSafeInteger(expires) && expires>stamp,410,'プレビューの保存期間を過ぎています。');
        store.run('DELETE FROM community_attachment_previews WHERE expires<=?',stamp);
        const existing=store.get('SELECT jpeg,width,height,expires FROM community_attachment_previews WHERE attachment=?',id);
        if(existing) {
          requireThat(Buffer.from(existing.jpeg).equals(body),409,'この添付にはプレビューが登録済みです。');
          dimensions.width=existing.width;
          dimensions.height=existing.height;
          expires=existing.expires;
          return;
        }
        requireThat(store.get('SELECT count(*) AS n FROM community_attachment_previews').n<maxStoredPreviews,
          507,'プレビューの保存上限に達しました。');
        store.run(`INSERT INTO community_attachment_previews(attachment,jpeg,width,height,expires)
          VALUES (?,?,?,?,?)`,id,body,dimensions.width,dimensions.height,expires);
        created=true;
      });
      json(res,created?201:200,{ok:true,preview:true,width:dimensions.width,height:dimensions.height,expires});
    } finally { activePreviewWrites--; }
  }
  async function preview(room,id,context,{memberScoped=false}={}) {
    if(context.method==='GET') return servePreview(room,id,context,{memberScoped});
    if(context.method==='PUT') return writePreview(room,id,context,{memberScoped});
    context.requireThat(false,404,'指定された操作は見つかりません。');
  }
  async function raw(context) {
    const {path,method,req,res,user,requireThat,stillAuthorized} = context;
    const incoming = method === 'POST' && path.match(/^\/api\/rooms\/([\w-]{1,64})\/uploads$/);
    if (incoming) {
      await upload(incoming[1],context);
      return true;
    }
    const previewRequest = (method === 'GET' || method === 'PUT') &&
      path.match(/^\/api\/attachments\/([0-9a-f-]{36})\/preview$/);
    if (previewRequest) {
      await preview(undefined,previewRequest[1],context,{memberScoped:true});
      return true;
    }
    const outgoing = (method === 'GET' || method === 'HEAD') && path.match(/^\/api\/attachments\/([0-9a-f-]{36})$/);
    if (outgoing) {
      await serveAttachment(undefined,outgoing[1],context,{memberScoped:true});
      return true;
    }
    return false;
  }
  function previewMetadata(item,uid,stamp) {
    const {previewOwner,previewPostedAt,hasPreview,...publicItem}=item;
    if (/^(?:image|video)\//.test(publicItem.type)) {
      publicItem.preview=!!hasPreview;
      publicItem.previewWritable=previewOwner===uid && previewPostedAt+attachmentPreviewLifetime>stamp;
    }
    return publicItem;
  }
  function library(room,url,requireThat,uid) {
    const kind = url.searchParams.get('kind');
    const before = url.searchParams.get('before');
    const query = url.searchParams.has('q') ?
      cleanText(url.searchParams.get('q'),80,requireThat,true).normalize('NFC') : '';
    requireThat(before===null || (/^\d{1,15}$/.test(before) && Number(before)>0),400,'一覧を開き直してください。');
    const edge = before ? Number(before) : Number.MAX_SAFE_INTEGER;
    let items;
    if (kind === 'links') {
      items = store.all(`SELECT l.id AS cursor,l.url,l.mid,m.at FROM community_links l
        JOIN messages m ON m.id=l.mid AND m.deleted IS NULL WHERE l.room=? AND l.id<? ORDER BY l.id DESC LIMIT 31`,room,edge);
    } else {
      requireThat(['images','videos','files'].includes(kind),400,'一覧の種類を確認してください。');
      const stamp=now();
      items = store.all(`SELECT a.rowid AS cursor,a.id,a.name,a.type,a.size,a.mid,m.at,
        m.at AS previewPostedAt,
        a.uid AS previewOwner,p.attachment IS NOT NULL AS hasPreview
        FROM community_attachments a
        JOIN messages m ON m.id=a.mid AND m.deleted IS NULL
        LEFT JOIN community_attachment_previews p ON p.attachment=a.id AND p.expires>?
        WHERE a.room=? AND a.rowid<?
        AND a.ready=1 AND a.purge_after IS NULL
        AND ((?='images' AND a.type LIKE 'image/%') OR (?='videos' AND a.type LIKE 'video/%')
          OR (?='files' AND a.type NOT LIKE 'image/%' AND a.type NOT LIKE 'video/%'))
        AND (?='' OR instr(lower(a.name),lower(?))>0)
        ORDER BY a.rowid DESC LIMIT 31`,stamp,room,edge,kind,kind,kind,query,query);
    }
    const page = items.slice(0,30);
    const stamp=now();
    return {items:page.map(({cursor,...item})=>kind==='links' ? item : previewMetadata(item,uid,stamp)),
      next:items.length>30 ? page.at(-1).cursor : null};
  }
  function note(room,{method,user,data,res,json,requireThat}) {
    if (method === 'GET') {
      const entry = store.get('SELECT body,updated FROM room_notes WHERE room=? AND uid=?',room,user.id);
      json(res,200,entry || {body:'',updated:null});
      return true;
    }
    if (method !== 'PATCH') return false;
    const body = cleanText(data.body,3000,requireThat,true);
    const updated = now();
    if (body) store.run(`INSERT INTO room_notes VALUES (?,?,?,?)
      ON CONFLICT(room,uid) DO UPDATE SET body=excluded.body,updated=excluded.updated`,room,user.id,body,updated);
    else store.run('DELETE FROM room_notes WHERE room=? AND uid=?',room,user.id);
    json(res,200,{body,updated});
    return true;
  }
  function tasks(room,member,taskId,{method,user,data,res,json,requireThat,notify}) {
    const uid = user.id;
    const fields = 'id,creator,title,done,at,updated';
    const available = () => store.get('SELECT count(*) AS n FROM room_tasks WHERE room=? AND done=0',room).n < 50;
    if (method === 'GET' && !taskId) {
      json(res,200,{items:store.all(`SELECT ${fields} FROM room_tasks WHERE room=? ORDER BY done,at DESC LIMIT 50`,room)});
      return true;
    }
    if (method === 'POST' && !taskId) {
      const title = cleanText(data.title,100,requireThat);
      requireThat(available(),409,'未完了のタスクが上限に達しました。');
      const time = now();
      const task = store.get(`INSERT INTO room_tasks(id,room,creator,title,at,updated)
        VALUES (?,?,?,?,?,?) RETURNING ${fields}`,randomUUID(),room,uid,title,time,time);
      notify(room,uid);
      json(res,201,{task});
      return true;
    }
    if (method === 'PATCH' && taskId) {
      requireThat(typeof data.done === 'boolean',400,'タスクの状態を確認してください。');
      const task = store.get(`SELECT ${fields} FROM room_tasks WHERE id=? AND room=?`,taskId,room);
      requireThat(task,404,'タスクを表示できません。');
      requireThat(member.kind==='dm' || member.owner===uid || task.creator===uid,403,'作成者かルーム管理者が変更できます。');
      if (!data.done && task.done) requireThat(available(),409,'未完了のタスクが上限に達しました。');
      const updated = store.get(`UPDATE room_tasks SET done=?,updated=? WHERE id=? AND room=? RETURNING ${fields}`,
        +data.done,now(),taskId,room);
      notify(room,uid);
      json(res,200,{task:updated});
      return true;
    }
    return false;
  }
  function receipts(mid,{user,requireThat}) {
    const message = store.get(`SELECT m.room,m.at,r.kind FROM messages m
      JOIN members x ON x.room=m.room AND x.uid=? JOIN rooms r ON r.id=m.room
      WHERE m.id=? AND m.uid=? AND m.deleted IS NULL`,user.id,mid,user.id);
    requireThat(message,404,'既読情報を表示できません。');
    const businessPolicy=businessReads.memberPolicy(message.room,message.at);
    if(businessPolicy?.hidden) return {kind:message.kind,count:null,people:[]};
    const consent = store.get('SELECT share_reads_since FROM users WHERE id=? AND share_reads=1',user.id);
    if (message.kind==='dm' && (!consent || message.at<consent.share_reads_since)) {
      return {kind:message.kind,count:null,people:[]};
    }
    const filter = `FROM members x JOIN users u ON u.id=x.uid
      WHERE x.room=? AND x.uid<>? AND x.seen>=? AND u.share_reads=1
      AND u.share_reads_since IS NOT NULL AND u.share_reads_since<=?`;
    const args = [message.room,user.id,mid,message.at];
    if (message.kind==='dm') {
      const people = store.all('SELECT u.id,u.name,u.avatar '+filter,...args);
      if(businessPolicy && store.get('SELECT 1 FROM members WHERE room=? AND uid=? AND seen>=?',
        message.room,businessPolicy.official.id,mid) && !people.some(person=>person.id===businessPolicy.official.id)) {
        people.push(businessPolicy.official);
      }
      return {kind:message.kind,count:people.length || null,people};
    }
    let count = store.get('SELECT count(*) AS n '+filter,...args).n;
    const people = store.all(`SELECT u.name,u.avatar ${filter}
      AND u.provider<>'official' AND u.share_group_read_names_since IS NOT NULL
      AND u.share_group_read_names_since<? AND x.joined_after_mid<? ORDER BY u.name,u.id`,
    ...args,message.at,mid);
    if(businessPolicy && store.get('SELECT 1 FROM members WHERE room=? AND uid=? AND seen>=?',
      message.room,businessPolicy.official.id,mid)) count++;
    return {kind:message.kind,count:count>=3 ? count : null,people};
  }
  const describeArticle = row => ({...row,
    provider:new URL(row.url).hostname.replace(/^www\./,'')==='codoc.jp'?'codoc':'外部サイト',preview:false});
  const operatorArticles = {
    list(room) {
      return store.all('SELECT id,title,url FROM room_articles WHERE room=? ORDER BY created DESC LIMIT 40',room)
        .map(describeArticle);
    },
    create(room,data,requireThat) {
      const title = cleanText(data.title,100,requireThat);
      const whole = cleanText(data.url,2000,requireThat);
      let url;
      try { url = new URL(whole); } catch { /* A malformed URL is rejected below. */ }
      requireThat(url?.protocol==='https:' && !url.username && !url.password && !url.port && publisherHosts.has(url.hostname),
        400,'登録済みの販売サービスのHTTPSリンクを入力してください。');
      requireThat(store.get('SELECT count(*) AS n FROM room_articles WHERE room=?',room).n<40,409,'作品案内の上限に達しました。');
      requireThat(!store.get('SELECT id FROM room_articles WHERE room=? AND url=?',room,url.href),409,
        'このリンクはすでに登録されています。');
      return describeArticle(store.get('INSERT INTO room_articles VALUES (?,?,?,?,?) RETURNING id,title,url',
        randomUUID(),room,title,url.href,now()));
    },
    remove(room,articleId,requireThat) {
      const item = store.get('DELETE FROM room_articles WHERE room=? AND id=? RETURNING id',room,articleId);
      requireThat(item,404,'作品案内を表示できません。');
    }
  };
  function articles(room,member,articleId,{method,user,data,res,json,requireThat,notify}) {
    requireThat(member.kind==='room',404,'作品案内を表示できません。');
    const canManage = member.owner===user.id;
    if (method === 'GET' && !articleId) {
      const items = operatorArticles.list(room);
      if (demo && !items.length && baseUrl) items.push({
        id:'sample-article',title:'サンプル記事の購読を体験',url:new URL('/demo-article',baseUrl).href,provider:'codoc連携の見本',preview:true
      });
      json(res,200,{items,canManage});
      return true;
    }
    requireThat(canManage,403,'ルーム管理者が作品案内を変更できます。');
    if (method === 'POST' && !articleId) {
      const item = operatorArticles.create(room,data,requireThat);
      notify(room,user.id);
      json(res,201,{article:item});
      return true;
    }
    if (method === 'PATCH' && articleId && data.remove === true) {
      operatorArticles.remove(room,articleId,requireThat);
      notify(room,user.id);
      json(res,200,{ok:true});
      return true;
    }
    return false;
  }
  function route(context) {
    const {path,url,method,user,json,res,requireThat} = context;
    const receiptMatch = method === 'GET' && path.match(/^\/api\/messages\/(\d{1,15})\/receipts$/);
    if (receiptMatch) {
      json(res,200,receipts(Number(receiptMatch[1]),context));
      return true;
    }
    const match = path.match(/^\/api\/rooms\/([\w-]{1,64})\/(library|note|tasks|articles)(?:\/([0-9a-f-]{36}))?$/);
    if (!match) return false;
    const [,room,action,taskId] = match;
    const member = roomMember(store,room,user.id);
    requireThat(member,404,'この会話は表示できません。');
    if (action === 'library' && method === 'GET' && !taskId) {
      json(res,200,library(room,url,requireThat,user.id));
      return true;
    }
    if (action === 'note' && !taskId) return note(room,context);
    if (action === 'tasks') return tasks(room,member,taskId,context);
    if (action === 'articles') return articles(room,member,taskId,context);
    return false;
  }
  function preparePost({room,uid,data,requireThat}) {
    const attachments = tokenized(data.attachments,fileIds,3,requireThat);
    for (const id of attachments) {
      requireThat(store.get(`SELECT 1 FROM community_attachments WHERE id=? AND room=? AND uid=?
        AND ready=1 AND mid IS NULL AND purge_after>?`,id,room,uid,now()),400,'添付が利用できません。選び直してください。');
    }
    const mentions = tokenized(data.mentions,ids,8,requireThat).filter(peer=>peer!==uid);
    for (const peer of mentions) {
      requireThat(roomMember(store,room,peer),400,'現在の参加者からメンションしてください。');
    }
    return {attachments,mentions};
  }
  function recordPost({room,mid,body,prepared}) {
    if (!prepared) return;
    for (const id of prepared.attachments) {
      store.run('UPDATE community_attachments SET mid=?,purge_after=NULL WHERE id=?',mid,id);
      store.run(`UPDATE community_attachment_previews SET expires=(SELECT at+? FROM messages WHERE id=?)
        WHERE attachment=?`,attachmentPreviewLifetime,mid,id);
    }
    for (const target of prepared.mentions) store.run('INSERT INTO community_mentions VALUES (?,?)',mid,target);
    setLinks(store,room,mid,body);
  }
  function edited({room,mid,body}) { setLinks(store,room,mid,body); }
  function deleted({mid}) {
    store.run(`DELETE FROM community_attachment_previews WHERE attachment IN
      (SELECT id FROM community_attachments WHERE mid=?)`,mid);
    store.run('UPDATE community_attachments SET purge_after=? WHERE mid=?',now(),mid);
    store.run('DELETE FROM community_links WHERE mid=?',mid);
    store.run('DELETE FROM community_mentions WHERE mid=?',mid);
  }
  const groups = rows => {
    const byId = new Map();
    for (const {mid,...row} of rows) {
      if (!byId.has(mid)) byId.set(mid,[]);
      byId.get(mid).push(row);
    }
    return byId;
  };
  function decorateAttachments({room,uid,result}) {
    if (!result.rows.length) return result;
    const lo = result.rows[0].id;
    const hi = result.rows.at(-1).id;
    const stamp=now();
    const assets = store.all(`SELECT a.id,a.mid,a.name,a.type,a.size,m.at AS previewPostedAt,a.uid AS previewOwner,
      p.attachment IS NOT NULL AS hasPreview FROM community_attachments a
      JOIN messages m ON m.id=a.mid AND m.room=a.room AND m.deleted IS NULL
      LEFT JOIN community_attachment_previews p ON p.attachment=a.id AND p.expires>?
      WHERE a.room=? AND a.mid BETWEEN ? AND ? AND a.ready=1 AND a.purge_after IS NULL ORDER BY a.at,a.id`,
    stamp,room,lo,hi).map(item=>previewMetadata(item,uid,stamp));
    const files = groups(assets);
    for (const row of result.rows) row.attachments = row.deleted ? [] : files.get(row.id) || [];
    return result;
  }
  function decorate({room,uid,result}) {
    decorateAttachments({room,uid,result});
    if (!result.rows.length) return result;
    const lo = result.rows[0].id;
    const hi = result.rows.at(-1).id;
    const mentions = store.all(`SELECT p.mid,u.id,u.name FROM community_mentions p JOIN users u ON u.id=p.uid
      JOIN messages m ON m.id=p.mid AND m.room=? AND m.deleted IS NULL
      JOIN members x ON x.room=m.room AND x.uid=u.id
      WHERE p.mid BETWEEN ? AND ? AND u.name<>'' ORDER BY u.name`,room,lo,hi);
    const recipients = groups(mentions);
    for (const row of result.rows) row.mentions = recipients.get(row.id) || [];
    return result;
  }
  const operatorAttachments = {
    upload,
    serve:(room,id,context)=>serveAttachment(room,id,context),
    preview:(room,id,context)=>preview(room,id,context),
    decorateRows:(room,rows,uid)=>decorateAttachments({room,uid,result:{rows}}).rows,
    attachmentsEnabled:!!media,
    attachmentMaxBytes:allowedBytes
  };
  return {raw,route,preparePost,recordPost,edited,deleted,decorate,sweep,operatorAttachments,operatorArticles,
    sessionFlags:{attachmentsEnabled:!!media,attachmentMaxBytes:allowedBytes}};
}
