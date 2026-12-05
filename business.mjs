import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { prepareBusinessMenu, readBusinessMenu, validateBusinessMenu, writeBusinessMenu } from './business-menu.mjs';
import { businessAccountMode } from './business-settings.mjs';
import { hasRestrictedBusinessTerms } from './business-workflow.mjs';

const maxAssetBytes = 2 * 1024 * 1024;
const demoAssetQuota = 10 * 1024 * 1024;
const liveAssetQuota = 64 * 1024 * 1024;
const previewLifetime = 15 * 60 * 1000;
const maxScheduleHorizon = 365 * 24 * 60 * 60 * 1000;
const orphanLifetime = 24 * 60 * 60 * 1000;
const idPattern = /^[\w-]{1,64}$/;
const imageTypes = new Set(['image/png','image/jpeg','image/webp','image/gif']);
const hash = value => createHash('sha256').update(value).digest('hex');

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_campaigns (
    id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES operator_accounts(id),
    body TEXT NOT NULL, card TEXT NOT NULL, audience TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft','sent')), count INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, updated INTEGER NOT NULL, sent INTEGER,
    draft_at INTEGER)`);
  if (!store.all('PRAGMA table_info(business_campaigns)').some(column=>column.name==='draft_at')) {
    store.run('ALTER TABLE business_campaigns ADD COLUMN draft_at INTEGER');
  }
  store.run('CREATE INDEX IF NOT EXISTS business_campaigns_account ON business_campaigns(account,updated DESC)');
  store.run(`CREATE TABLE IF NOT EXISTS business_campaign_schedules (
    campaign TEXT PRIMARY KEY REFERENCES business_campaigns(id),
    account TEXT NOT NULL REFERENCES operator_accounts(id), revision INTEGER NOT NULL,
    targets TEXT NOT NULL, scheduled_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('scheduled','failed','completed')),
    failure TEXT, scheduled_by TEXT NOT NULL REFERENCES operator_users(id),
    created INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS business_schedule_due ON business_campaign_schedules(state,scheduled_at)');
  store.run(`CREATE TABLE IF NOT EXISTS business_campaign_schedule_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, campaign TEXT NOT NULL REFERENCES business_campaigns(id),
    code TEXT NOT NULL, actor TEXT REFERENCES operator_users(id), detail TEXT NOT NULL, at INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS business_delivery_outbox (
    campaign TEXT NOT NULL REFERENCES business_campaigns(id), room TEXT NOT NULL REFERENCES rooms(id),
    mid INTEGER NOT NULL UNIQUE REFERENCES messages(id), uid TEXT NOT NULL REFERENCES users(id),
    published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)), created INTEGER NOT NULL,
    PRIMARY KEY(campaign,room))`);
  store.run(`CREATE TABLE IF NOT EXISTS business_campaign_actors (
    campaign TEXT PRIMARY KEY REFERENCES business_campaigns(id),
    created_by TEXT NOT NULL REFERENCES operator_users(id), updated_by TEXT NOT NULL REFERENCES operator_users(id),
    sent_by TEXT REFERENCES operator_users(id))`);
  store.run(`CREATE TABLE IF NOT EXISTS business_campaign_messages (
    campaign TEXT NOT NULL REFERENCES business_campaigns(id), room TEXT NOT NULL REFERENCES rooms(id),
    mid INTEGER NOT NULL UNIQUE REFERENCES messages(id), PRIMARY KEY(campaign,room))`);
  store.run(`CREATE TABLE IF NOT EXISTS business_previews (
    hash TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES business_campaigns(id),
    revision INTEGER NOT NULL, targets TEXT NOT NULL, expires INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS business_preview_expiry ON business_previews(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS business_menus (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id), items TEXT NOT NULL, updated INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS business_subscriptions (
    account TEXT NOT NULL REFERENCES operator_accounts(id), room TEXT NOT NULL REFERENCES rooms(id),
    subscribed INTEGER NOT NULL CHECK (subscribed IN (0,1)), updated INTEGER NOT NULL,
    PRIMARY KEY(account,room))`);
  store.run(`CREATE TABLE IF NOT EXISTS business_assets (
    id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES operator_accounts(id), type TEXT NOT NULL,
    size INTEGER NOT NULL, created INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0, body BLOB)`);
}

function parsed(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function campaignView(row) {
  const scheduled = row.schedule_state === 'scheduled';
  const failed = row.schedule_state === 'failed';
  return {
    id:row.id, body:row.body, card:parsed(row.card,{}), audience:parsed(row.audience,{}),
    status:scheduled?'scheduled':failed?'failed':row.status, count:row.count,
    updated:row.updated, sent:row.sent ?? null,
    scheduledAt:row.scheduled_at ?? null, draftAt:row.draft_at ?? null,
    failure:failed ? row.failure || 'delivery_failed' : null
  };
}

function optionalText(value, max, requireThat, label) {
  requireThat(value === undefined || typeof value === 'string',400,label+'を確認してください。');
  const result = (value || '').trim();
  requireThat(result.length <= max && !result.includes('\0'),400,label+'は'+max+'文字以内で入力してください。');
  return result;
}

function webUrl(value, requireThat) {
  const text = optionalText(value,2048,requireThat,'リンク');
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { /* checked below */ }
  requireThat(url?.protocol === 'https:' && !url.username && !url.password,400,'https:// から始まるリンクを入力してください。');
  return url.href;
}

function checkedCard(value, account, store, requireThat) {
  requireThat(value === undefined || (value && typeof value === 'object' && !Array.isArray(value)),400,
    'カードを確認してください。');
  const card = value || {};
  const image = optionalText(card.image,64,requireThat,'画像');
  requireThat(!image || idPattern.test(image),400,'画像を確認してください。');
  if (image) requireThat(store.get('SELECT 1 FROM business_assets WHERE id=? AND account=? AND ready=1',image,account),
    404,'画像が見つかりません。');
  return {
    url:webUrl(card.url,requireThat), label:optionalText(card.label,80,requireThat,'リンク名'),
    image, alt:optionalText(card.alt,160,requireThat,'画像の説明')
  };
}

function checkedAudience(value, account, store, requireThat) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value),400,'配信先を確認してください。');
  requireThat(['group','direct','all-direct'].includes(value.kind),400,'配信先を確認してください。');
  const room = value.room === undefined || value.room === null ? '' : String(value.room);
  if (value.kind === 'group') {
    requireThat(idPattern.test(room) && store.get('SELECT 1 FROM operator_groups WHERE account=? AND room=?',account,room),
      404,'配信先のグループが見つかりません。');
  } else if (value.kind === 'direct') {
    requireThat(idPattern.test(room) && store.get('SELECT 1 FROM operator_threads WHERE account=? AND room=?',account,room),
      404,'配信先の個別チャットが見つかりません。');
  } else requireThat(!room,400,'一斉配信では個別のルームを指定しないでください。');
  return {kind:value.kind,...(room ? {room} : {})};
}

function checkedCampaign(data, account, store, requireThat) {
  requireThat(data && typeof data === 'object' && !Array.isArray(data),400,'配信内容を確認してください。');
  const body = optionalText(data.body,4000,requireThat,'本文');
  const card = checkedCard(data.card,account,store,requireThat);
  const draftAt=data.draftAt;
  requireThat(body || card.url || card.image,400,'本文、リンク、画像のいずれかを入力してください。');
  requireThat(draftAt==null || (Number.isSafeInteger(draftAt) && draftAt>0 && draftAt<Date.now()+maxScheduleHorizon),
    400,'配信予定日時を確認してください。');
  return {body,card,audience:checkedAudience(data.audience,account,store,requireThat),draftAt};
}

function mimeMatches(type, bytes) {
  if (type === 'image/png') return bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/gif') return bytes.length >= 6 && ['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii'));
  if (type === 'image/webp') return bytes.length >= 12 && bytes.subarray(0,4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8,12).toString('ascii') === 'WEBP';
  return false;
}

async function readBody(req, requireThat) {
  const chunks = [];
  let size = 0;
  for await (const chunk of (req.iterator ? req.iterator({destroyOnReturn:false}) : req.body || [])) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    requireThat(size <= maxAssetBytes,413,'画像は2MB以内にしてください。');
    chunks.push(bytes);
  }
  requireThat(size > 0,400,'画像を選択してください。');
  return Buffer.concat(chunks);
}

function normalizedMedia(value) {
  if (!value) return null;
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) return {body:value,status:200};
  if (value.body) return value;
  return null;
}

export function createBusiness({store,media,demo=false}={}) {
  prepare(store);
  prepareBusinessMenu(store);
  const imageEnabled = !!media || demo;
  let sweeping = null;
  let pausedAccount = () => false;
  let closedGroup = () => false;
  let publisher = null;
  let scheduler = null;

  function campaign(account,id) {
    return store.get(`SELECT c.*,s.state AS schedule_state,s.scheduled_at,s.failure
      FROM business_campaigns c LEFT JOIN business_campaign_schedules s ON s.campaign=c.id
      WHERE c.account=? AND c.id=?`,account,id);
  }

  function targetRows(account, audience) {
    if (audience.kind === 'group') {
      if (closedGroup(audience.room)) return [];
      return store.all(`SELECT r.id,r.title,
        (SELECT count(*) FROM members mx JOIN users ux ON ux.id=mx.uid
          WHERE mx.room=r.id AND ux.provider<>'official') AS count
        FROM operator_groups g JOIN rooms r ON r.id=g.room
        WHERE g.account=? AND g.room=? ORDER BY r.id`,account,audience.room);
    }
    if (audience.kind === 'direct') {
      return store.all(`SELECT r.id,u.name AS title,1 AS count FROM operator_threads t JOIN rooms r ON r.id=t.room
        JOIN users u ON u.id=t.member LEFT JOIN business_subscriptions s ON s.account=t.account AND s.room=t.room
        WHERE t.account=? AND t.room=? AND coalesce(s.subscribed,1)=1 ORDER BY r.id`,account,audience.room);
    }
    return store.all(`SELECT r.id,u.name AS title,1 AS count FROM operator_threads t JOIN rooms r ON r.id=t.room
      JOIN users u ON u.id=t.member LEFT JOIN business_subscriptions s ON s.account=t.account AND s.room=t.room
      WHERE t.account=? AND coalesce(s.subscribed,1)=1 ORDER BY r.id`,account);
  }

  function targetBinding(account,audience) {
    return targetRows(account,audience).map(room=>({
      room:room.id,
      members:store.all(`SELECT m.uid FROM members m JOIN users u ON u.id=m.uid
        WHERE m.room=? AND u.provider<>'official' ORDER BY m.uid`,room.id).map(item=>item.uid)
    }));
  }

  function eligibleSnapshotRooms(account,audience,snapshot) {
    if (!Array.isArray(snapshot)) return {failure:'invalid_snapshot',rooms:[]};
    if (audience.kind === 'group') {
      if (closedGroup(audience.room)) return {failure:'group_closed',rooms:[]};
      const current = targetBinding(account,audience);
      if (JSON.stringify(current) !== JSON.stringify(snapshot)) return {failure:'audience_changed',rooms:[]};
      const rooms = targetRows(account,audience);
      return rooms.length && rooms[0].count > 0 ? {rooms} : {failure:'no_recipients',rooms:[]};
    }
    const rooms = [];
    for (const target of snapshot) {
      if (!target || !idPattern.test(target.room) || !Array.isArray(target.members) ||
          !target.members.every(id=>idPattern.test(id))) continue;
      const row = store.get(`SELECT r.id,u.name AS title,1 AS count,t.member FROM operator_threads t
        JOIN rooms r ON r.id=t.room JOIN users u ON u.id=t.member
        JOIN members member ON member.room=t.room AND member.uid=t.member
        LEFT JOIN business_subscriptions s ON s.account=t.account AND s.room=t.room
        WHERE t.account=? AND t.room=? AND coalesce(s.subscribed,1)=1`,account,target.room);
      if (!row || !target.members.includes(row.member)) continue;
      const current = store.all(`SELECT m.uid FROM members m JOIN users u ON u.id=m.uid
        WHERE m.room=? AND u.provider<>'official' ORDER BY m.uid`,row.id).map(item=>item.uid);
      if (current.some(uid=>!target.members.includes(uid))) continue;
      rooms.push({id:row.id,title:row.title,count:1});
    }
    return rooms.length ? {rooms} : {failure:'no_recipients',rooms:[]};
  }

  function failSchedule(row,code,now) {
    store.run(`UPDATE business_campaign_schedules SET state='failed',failure=?,updated=?
      WHERE campaign=? AND state='scheduled'`,code,now,row.id);
    store.run('UPDATE business_campaigns SET updated=? WHERE id=?',now,row.id);
    store.run(`INSERT INTO business_campaign_schedule_events(campaign,code,actor,detail,at)
      VALUES (?,'failed',?,?,?)`,row.id,row.scheduled_by,code,now);
    return {state:'failed',delivered:[]};
  }

  function restrictedCampaign(room,row) {
    const card=parsed(row.card,{});
    return hasRestrictedBusinessTerms(store,room,[row.body,card.label,card.alt,card.url].filter(Boolean).join('\n'));
  }

  function deliverScheduled(id,now) {
    const delivered = [];
    return store.transaction(()=>{
      const row = store.get(`SELECT c.*,s.revision AS scheduled_revision,s.targets,s.scheduled_at,
        s.scheduled_by,s.state AS schedule_state FROM business_campaigns c
        JOIN business_campaign_schedules s ON s.campaign=c.id
        WHERE c.id=? AND s.state='scheduled' AND s.scheduled_at<=?`,id,now);
      if (!row) return {state:'skip',delivered};
      if (pausedAccount(row.account)) return failSchedule(row,'business_paused',now);
      if (row.status !== 'draft' || row.revision !== row.scheduled_revision) {
        return failSchedule(row,'campaign_changed',now);
      }
      const audience = parsed(row.audience,{});
      const eligible = eligibleSnapshotRooms(row.account,audience,parsed(row.targets,[]));
      if (eligible.failure) return failSchedule(row,eligible.failure,now);
      if (restrictedCampaign(eligible.rooms[0].id,row)) return failSchedule(row,'restricted_content',now);
      const accountRecord = store.get('SELECT shadow_uid FROM operator_accounts WHERE id=?',row.account);
      if (!accountRecord) return failSchedule(row,'account_missing',now);
      for (const room of eligible.rooms) {
        const message = store.get('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?) RETURNING id',
          room.id,accountRecord.shadow_uid,row.body,now);
        store.run('INSERT INTO business_campaign_messages VALUES (?,?,?)',row.id,room.id,message.id);
        store.run(`INSERT INTO business_delivery_outbox(campaign,room,mid,uid,published,created)
          VALUES (?,?,?,?,0,?)`,row.id,room.id,message.id,accountRecord.shadow_uid,now);
        delivered.push({room:room.id,mid:message.id,uid:accountRecord.shadow_uid});
      }
      const count = eligible.rooms.reduce((sum,room)=>sum+room.count,0);
      store.run(`UPDATE business_campaigns SET status='sent',count=?,sent=?,updated=?
        WHERE id=? AND status='draft'`,count,now,now,row.id);
      store.run(`UPDATE business_campaign_schedules SET state='completed',failure=NULL,updated=?
        WHERE campaign=? AND state='scheduled'`,now,row.id);
      store.run('UPDATE business_campaign_actors SET updated_by=?,sent_by=? WHERE campaign=?',
        row.scheduled_by,row.scheduled_by,row.id);
      store.run('DELETE FROM business_previews WHERE campaign=?',row.id);
      store.run(`INSERT INTO business_campaign_schedule_events(campaign,code,actor,detail,at)
        VALUES (?,'sent',?,'',?)`,row.id,row.scheduled_by,now);
      return {state:'sent',delivered};
    });
  }

  async function flushOutbox() {
    if (!publisher) return false;
    const pending = store.all(`SELECT campaign,room,mid,uid FROM business_delivery_outbox
      WHERE published=0 ORDER BY created,campaign,room LIMIT 200`);
    const byUser = new Map();
    for (const row of pending) {
      if (!byUser.has(row.uid)) byUser.set(row.uid,[]);
      byUser.get(row.uid).push(row);
    }
    for (const [uid,rows] of byUser) {
      await publisher(rows.map(row=>({room:row.room,mid:row.mid})),uid);
      store.transaction(()=>{
        for (const row of rows) store.run(`UPDATE business_delivery_outbox SET published=1
          WHERE campaign=? AND room=? AND mid=?`,row.campaign,row.room,row.mid);
      });
    }
    return pending.length > 0;
  }

  function audiences(account) {
    const groups = store.all(`SELECT r.id,r.title,
      (SELECT count(*) FROM members mx JOIN users ux ON ux.id=mx.uid
        WHERE mx.room=r.id AND ux.provider<>'official') AS count
      FROM operator_groups g JOIN rooms r ON r.id=g.room WHERE g.account=? ORDER BY r.created DESC`,account);
    const direct = store.all(`SELECT t.room AS id,u.name AS title FROM operator_threads t
      JOIN users u ON u.id=t.member WHERE t.account=? ORDER BY t.created DESC`,account);
    const allDirectCount = store.get(`SELECT count(*) AS count FROM operator_threads t
      LEFT JOIN business_subscriptions s ON s.account=t.account AND s.room=t.room
      WHERE t.account=? AND coalesce(s.subscribed,1)=1`,account)?.count || 0;
    return {groups:groups.filter(group=>!closedGroup(group.id)),direct,allDirectCount};
  }

  async function loadAsset(record) {
    let value;
    if (record.body) value = {body:Buffer.from(record.body),status:200,contentLength:record.size};
    else value = normalizedMedia(await media?.get(record.id));
    return value;
  }

  function serveAsset(res, record, value) {
    if (!value) return false;
    const headers = {
      'Content-Type':record.type,'Content-Length':String(value.contentLength ?? record.size),
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Cross-Origin-Resource-Policy':'same-origin'
    };
    res.writeHead(value.status || 200,headers).end(value.body);
    return true;
  }

  async function manageRoute(context) {
    const {path,method,req,res,input,requireThat,json,notify,publishMessages,throttle,account,member,operator,currentAgain}=context;
    requireThat(member,404,'運営アカウントが見つかりません。');
    if (method !== 'GET') requireThat(['owner','admin'].includes(member.role),403,'この操作を行う権限がありません。');
    const prefix = '/api/manage/accounts/'+account;
    const rest = path.slice(prefix.length);

    if (rest === '/campaigns' && method === 'GET') {
      const campaigns = store.all(`SELECT c.*,s.state AS schedule_state,s.scheduled_at,s.failure
        FROM business_campaigns c LEFT JOIN business_campaign_schedules s ON s.campaign=c.id
        WHERE c.account=? ORDER BY c.updated DESC LIMIT 100`,account)
        .map(campaignView);
      const historyCount = store.get('SELECT count(*) AS count FROM business_campaigns WHERE account=?',account)?.count || 0;
      return json(res,200,{campaigns,historyCount,audiences:audiences(account),imageEnabled});
    }
    if (rest === '/campaigns' && method === 'POST') {
      const value = checkedCampaign(await input(req),account,store,requireThat);
      currentAgain();
      const id = randomUUID();
      const now = Date.now();
      store.transaction(()=>{
        store.run(`INSERT INTO business_campaigns
          (id,account,body,card,audience,status,count,revision,created,updated,sent,draft_at)
          VALUES (?,?,?,?,?,'draft',0,1,?,?,NULL,?)`,id,account,value.body,JSON.stringify(value.card),
          JSON.stringify(value.audience),now,now,value.draftAt ?? null);
        store.run('INSERT INTO business_campaign_actors VALUES (?,?,?,NULL)',id,operator.id,operator.id);
      });
      return json(res,201,{campaign:campaignView(campaign(account,id))});
    }
    const campaignMatch = rest.match(/^\/campaigns\/([\w-]{1,64})(?:\/(preview|send|schedule|cancel))?$/);
    if (campaignMatch) {
      const [,id,action] = campaignMatch;
      let row = campaign(account,id);
      requireThat(row,404,'配信が見つかりません。');
      if (!action && method === 'PATCH') {
        requireThat(row.status === 'draft' && !row.schedule_state,409,'予約中または送信済みの配信は変更できません。');
        const value = checkedCampaign(await input(req),account,store,requireThat);
        currentAgain();
        const now = Date.now();
        store.transaction(()=>{
          const latest = campaign(account,id);
          requireThat(latest?.status === 'draft' && !latest.schedule_state,409,
            '予約中または送信済みの配信は変更できません。');
          store.run(`UPDATE business_campaigns SET body=?,card=?,audience=?,draft_at=?,revision=revision+1,updated=?
            WHERE account=? AND id=? AND status='draft'`,value.body,JSON.stringify(value.card),
            JSON.stringify(value.audience),value.draftAt===undefined ? latest.draft_at : value.draftAt,now,account,id);
          store.run('DELETE FROM business_previews WHERE campaign=?',id);
          store.run('UPDATE business_campaign_actors SET updated_by=? WHERE campaign=?',operator.id,id);
        });
        return json(res,200,{campaign:campaignView(campaign(account,id))});
      }
      if (action === 'preview' && method === 'POST') {
        throttle?.('business-preview:'+account,120);
        requireThat(row.status === 'draft' && !row.schedule_state,409,'予約中または送信済みの配信です。');
        currentAgain();
        const audience = parsed(row.audience,{});
        const rooms = targetRows(account,audience);
        requireThat(!rooms.length || !restrictedCampaign(rooms[0].id,row),400,
          '送信できない表現が含まれています。配信内容を修正してください。');
        requireThat(audience.kind !== 'all-direct' || rooms.length <= 200,409,
          '一斉配信は1回200件以内にしてください。');
        const binding = targetBinding(account,audience);
        const value = randomBytes(32).toString('base64url');
        const now = Date.now();
        store.transaction(()=>{
          store.run('DELETE FROM business_previews WHERE expires<=?',now);
          store.run('INSERT INTO business_previews VALUES (?,?,?,?,?)',hash(value),id,row.revision,
            JSON.stringify(binding),now+previewLifetime);
        });
        return json(res,200,{count:rooms.reduce((sum,room)=>sum+room.count,0),rooms,token:value});
      }
      if (action === 'schedule' && method === 'POST') {
        requireThat(typeof scheduler === 'function',503,'予約配信は現在利用できません。');
        const data = await input(req);
        requireThat(typeof data.token === 'string' && data.token.length <= 256,400,'送信確認をやり直してください。');
        requireThat(Number.isSafeInteger(data.scheduledAt),400,'配信日時を確認してください。');
        currentAgain();
        const now = Date.now();
        requireThat(data.scheduledAt > now && data.scheduledAt <= now+maxScheduleHorizon,400,
          '配信日時は1年以内の未来を指定してください。');
        row = store.transaction(()=>{
          const latest = campaign(account,id);
          requireThat(latest?.status === 'draft' && !latest.schedule_state,409,
            '予約中または送信済みの配信です。');
          requireThat(!pausedAccount(account),409,'このビジネスの配信は一時停止中です。');
          const preview = store.get(`SELECT * FROM business_previews
            WHERE hash=? AND campaign=? AND expires>?`,hash(data.token),id,now);
          requireThat(preview && preview.revision === latest.revision,409,'配信先の確認をやり直してください。');
          const audience = parsed(latest.audience,{});
          const rooms = targetRows(account,audience);
          requireThat(audience.kind !== 'all-direct' || rooms.length <= 200,409,
            '一斉配信は1回200件以内にしてください。');
          requireThat(rooms.reduce((sum,room)=>sum+room.count,0)>0,409,'配信できる参加者がいません。');
          requireThat(JSON.stringify(targetBinding(account,audience)) === preview.targets,409,
            '配信先が変わりました。もう一度確認してください。');
          store.run(`INSERT INTO business_campaign_schedules
            (campaign,account,revision,targets,scheduled_at,state,failure,scheduled_by,created,updated)
            VALUES (?,?,?,?,?,'scheduled',NULL,?,?,?)`,id,account,latest.revision,preview.targets,
            data.scheduledAt,operator.id,now,now);
          store.run('DELETE FROM business_previews WHERE campaign=?',id);
          store.run('UPDATE business_campaigns SET updated=? WHERE id=?',now,id);
          store.run('UPDATE business_campaign_actors SET updated_by=? WHERE campaign=?',operator.id,id);
          store.run(`INSERT INTO business_campaign_schedule_events(campaign,code,actor,detail,at)
            VALUES (?,'scheduled',?,'',?)`,id,operator.id,now);
          return campaign(account,id);
        });
        try { await scheduler(); }
        catch (error) {
          // The persisted reservation is authoritative. A later request, process restart, or
          // Durable Object alarm retry re-arms it; never turn a transient alarm error into a
          // permanent campaign failure after the schedule transaction has committed.
          console.error('予約配信の起動に失敗しました',error?.name || 'Error');
        }
        return json(res,200,{campaign:campaignView(campaign(account,id))});
      }
      if (action === 'cancel' && method === 'POST') {
        await input(req);
        currentAgain();
        const now = Date.now();
        row = store.transaction(()=>{
          const latest = campaign(account,id);
          requireThat(latest && ['scheduled','failed'].includes(latest.schedule_state),409,
            '取り消せる予約配信がありません。');
          store.run('DELETE FROM business_campaign_schedules WHERE campaign=?',id);
          store.run('UPDATE business_campaigns SET updated=? WHERE id=?',now,id);
          store.run('UPDATE business_campaign_actors SET updated_by=? WHERE campaign=?',operator.id,id);
          store.run(`INSERT INTO business_campaign_schedule_events(campaign,code,actor,detail,at)
            VALUES (?,'cancelled',?,'',?)`,id,operator.id,now);
          return campaign(account,id);
        });
        try { await scheduler?.(); } catch { /* Housekeeping also re-arms the next persisted schedule. */ }
        return json(res,200,{campaign:campaignView(row)});
      }
      if (action === 'send' && method === 'POST') {
        const data = await input(req);
        requireThat(typeof data.token === 'string' && data.token.length <= 256,400,'送信確認をやり直してください。');
        currentAgain();
        let delivered = [];
        row = store.transaction(()=>{
          const latest = campaign(account,id);
          requireThat(latest,404,'配信が見つかりません。');
          if (latest.status === 'sent') return latest;
          requireThat(!latest.schedule_state,409,'予約中または失敗した配信は先に取り消してください。');
          requireThat(!pausedAccount(account),409,'このビジネスの配信は一時停止中です。');
          const preview = store.get(`SELECT * FROM business_previews
            WHERE hash=? AND campaign=? AND expires>?`,hash(data.token),id,Date.now());
          requireThat(preview && preview.revision === latest.revision,409,'配信先の確認をやり直してください。');
          const audience = parsed(latest.audience,{});
          const rooms = targetRows(account,audience);
          requireThat(audience.kind !== 'all-direct' || rooms.length <= 200,409,
            '一斉配信は1回200件以内にしてください。');
          requireThat(rooms.reduce((sum,room)=>sum+room.count,0) > 0,409,
            '配信できる参加者がいません。');
          const binding = targetBinding(account,audience);
          requireThat(JSON.stringify(binding) === preview.targets,409,'配信先が変わりました。もう一度確認してください。');
          requireThat(!restrictedCampaign(rooms[0].id,latest),400,
            '送信できない表現が含まれています。配信内容を修正してください。');
          const accountRecord = store.get('SELECT shadow_uid FROM operator_accounts WHERE id=?',account);
          requireThat(accountRecord,404,'運営アカウントが見つかりません。');
          const at = Date.now();
          for (const room of rooms) {
            const message = store.get('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?) RETURNING id',
              room.id,accountRecord.shadow_uid,latest.body,at);
            store.run('INSERT INTO business_campaign_messages VALUES (?,?,?)',id,room.id,message.id);
            delivered.push({room:room.id,mid:message.id});
          }
          store.run(`UPDATE business_campaigns SET status='sent',count=?,sent=?,updated=?
            WHERE account=? AND id=? AND status='draft'`,rooms.reduce((sum,room)=>sum+room.count,0),at,at,account,id);
          store.run('UPDATE business_campaign_actors SET updated_by=?,sent_by=? WHERE campaign=?',operator.id,operator.id,id);
          store.run('DELETE FROM business_previews WHERE campaign=?',id);
          return campaign(account,id);
        });
        if (delivered.length) await publishMessages?.(delivered,member.shadow_uid);
        return json(res,200,{campaign:campaignView(row)});
      }
      requireThat(false,405,'この操作には対応していません。');
    }

    if (rest === '/menu' && method === 'GET') {
      return json(res,200,{...readBusinessMenu(store,account,true),imageEnabled});
    }
    if (rest === '/menu' && method === 'PATCH') {
      const data = await input(req);
      currentAgain();
      const value = validateBusinessMenu({data,account,store,requireThat,optionalText,webUrl});
      writeBusinessMenu(store,account,value);
      const rooms = store.all(`SELECT room FROM operator_groups WHERE account=?
        UNION SELECT room FROM operator_threads WHERE account=? LIMIT 250`,account,account);
      for (const room of rooms) {
        try { notify(room.room,member.shadow_uid); }
        catch (error) { console.error('メニュー更新通知に失敗しました',error?.name || 'Error'); }
      }
      return json(res,200,{...readBusinessMenu(store,account,true),imageEnabled});
    }
    if (rest === '/assets' && method === 'POST') {
      requireThat(imageEnabled,503,'画像アップロードは現在利用できません。');
      const type = (req.headers['content-type'] || '').split(';',1)[0].trim().toLowerCase();
      requireThat(imageTypes.has(type),415,'PNG、JPEG、WebP、GIF画像を選択してください。');
      const body = await readBody(req,requireThat);
      requireThat(mimeMatches(type,body),400,'画像データを読み込めませんでした。');
      currentAgain();
      const id = randomUUID();
      const now = Date.now();
      store.transaction(()=>{
        const used = store.get('SELECT coalesce(sum(size),0) AS bytes FROM business_assets WHERE account=?',account)?.bytes || 0;
        requireThat(used + body.length <= (demo ? demoAssetQuota : liveAssetQuota),413,
          '画像保存の上限に達しました。未使用の画像を整理してください。');
        store.run('INSERT INTO business_assets VALUES (?,?,?,?,?,0,?)',id,account,type,body.length,now,
          media ? null : body);
      });
      try {
        if (media) await media.put(id,body,{name:'business-'+id+'.'+type.split('/')[1].replace('jpeg','jpg'),type});
        currentAgain();
        store.run('UPDATE business_assets SET ready=1 WHERE id=? AND account=?',id,account);
      } catch (error) {
        let cleaned = false;
        try {
          await media?.delete?.(id);
          cleaned = true;
        } catch { /* Keep the failed upload hidden until the provider confirms deletion. */ }
        if (cleaned) store.run('DELETE FROM business_assets WHERE id=? AND account=? AND ready=0',id,account);
        else store.run('UPDATE business_assets SET ready=2 WHERE id=? AND account=? AND ready=0',id,account);
        throw error;
      }
      return json(res,201,{id});
    }
    const assetMatch = rest.match(/^\/assets\/([\w-]{1,64})$/);
    if (assetMatch && method === 'GET') {
      const record = store.get('SELECT * FROM business_assets WHERE account=? AND id=? AND ready=1',account,assetMatch[1]);
      requireThat(record,404,'画像が見つかりません。');
      currentAgain();
      const value = await loadAsset(record);
      currentAgain();
      requireThat(serveAsset(res,record,value),404,'画像が見つかりません。');
      return;
    }
    return false;
  }

  function roomAccount(room, uid) {
    return store.get(`SELECT t.account,'direct' AS kind FROM operator_threads t
      JOIN members m ON m.room=t.room AND m.uid=? WHERE t.room=?
      UNION ALL SELECT g.account,'group' AS kind FROM operator_groups g
      JOIN members m ON m.room=g.room AND m.uid=? WHERE g.room=? LIMIT 1`,uid,room,uid,room);
  }

  async function memberRoute({path,method,user,data,res,json,requireThat,notify}) {
    const match = path.match(/^\/api\/rooms\/([\w-]{1,64})\/business-menu$/);
    if (!match) return false;
    const room = match[1];
    const linked = roomAccount(room,user.id);
    requireThat(linked,404,'この会話にはビジネスメニューがありません。');
    const menu = readBusinessMenu(store,linked.account);
    const mode = businessAccountMode(store,linked.account);
    if (method === 'GET') {
      const setting = linked.kind === 'direct' && store.get('SELECT subscribed FROM business_subscriptions WHERE account=? AND room=?',linked.account,room);
      return json(res,200,{...menu,mode,subscribed:linked.kind === 'direct' ? setting?.subscribed !== 0 : null});
    }
    if (method === 'PATCH') {
      requireThat(linked.kind === 'direct',403,'グループでは配信設定を変更できません。');
      requireThat(typeof data?.subscribed === 'boolean',400,'配信設定を確認してください。');
      store.run(`INSERT INTO business_subscriptions(account,room,subscribed,updated) VALUES (?,?,?,?)
        ON CONFLICT(account,room) DO UPDATE SET subscribed=excluded.subscribed,updated=excluded.updated`,
      linked.account,room,+data.subscribed,Date.now());
      notify(null,user.id);
      return json(res,200,{...menu,mode,subscribed:data.subscribed});
    }
    requireThat(false,405,'この操作には対応していません。');
  }

  function memberAsset(id,uid) {
    const now=Date.now();
    return store.get(`SELECT a.* FROM business_assets a WHERE a.id=? AND a.ready=1 AND (
      EXISTS (
        SELECT 1 FROM business_campaigns c JOIN business_campaign_messages bm ON bm.campaign=c.id
        JOIN messages msg ON msg.id=bm.mid AND msg.deleted IS NULL
        JOIN members m ON m.room=bm.room AND m.uid=?
        WHERE c.account=a.account AND json_extract(c.card,'$.image')=a.id AND c.status='sent'
      ) OR EXISTS (
        SELECT 1 FROM business_menus menu LEFT JOIN business_menu_settings setting ON setting.account=menu.account
        WHERE menu.account=a.account AND coalesce(setting.enabled,1)=1
          AND (setting.starts IS NULL OR setting.starts<=?) AND (setting.ends IS NULL OR setting.ends>?)
          AND (setting.background=a.id OR EXISTS (
            SELECT 1 FROM json_each(menu.items) item WHERE json_extract(item.value,'$.image')=a.id
          )) AND (
          EXISTS (SELECT 1 FROM operator_threads t JOIN members m ON m.room=t.room AND m.uid=?
            WHERE t.account=a.account)
          OR EXISTS (SELECT 1 FROM operator_groups g JOIN members m ON m.room=g.room AND m.uid=?
            WHERE g.account=a.account)
        )
      ))`,id,uid,now,now,uid,uid);
  }

  async function memberAssetRoute({path,method,user,res,requireThat,stillAuthorized}) {
    const match = path.match(/^\/api\/business\/assets\/([\w-]{1,64})$/);
    if (!match) return false;
    requireThat(method === 'GET',405,'この操作には対応していません。');
    let record = memberAsset(match[1],user.id);
    requireThat(record,404,'画像が見つかりません。');
    const value = await loadAsset(record);
    requireThat(stillAuthorized(),401,'サインインしてください。');
    record = memberAsset(match[1],user.id);
    requireThat(record,404,'画像が見つかりません。');
    requireThat(serveAsset(res,record,value),404,'画像が見つかりません。');
    return true;
  }

  function decorate({room,result}) {
    if (!result?.rows?.length) return result;
    const byId = new Map(store.all(`SELECT bm.mid,bm.campaign,c.card FROM business_campaign_messages bm
      JOIN business_campaigns c ON c.id=bm.campaign WHERE bm.room=?`,room).map(row=>[row.mid,row]));
    for (const row of result.rows) {
      if (row.deleted) continue;
      const value = byId.get(row.id);
      if (!value) continue;
      const card = parsed(value.card,{});
      row.business = {campaign:value.campaign,card};
    }
    return result;
  }

  function decorateInbox(uid, rows) {
    const official = new Map(store.all(`SELECT t.room AS id,t.account,coalesce(s.mode,'chat') AS mode,
      coalesce(rs.visibility,'mutual')='mutual' AS member_receipts FROM operator_threads t
      LEFT JOIN business_settings s ON s.account=t.account
      LEFT JOIN business_read_settings rs ON rs.account=t.account WHERE t.member=?
      UNION SELECT g.room AS id,g.account,coalesce(s.mode,'chat') AS mode,
      coalesce(rs.visibility,'mutual')='mutual' AS member_receipts FROM operator_groups g
      JOIN members m ON m.room=g.room AND m.uid=? LEFT JOIN business_settings s ON s.account=g.account
      LEFT JOIN business_read_settings rs ON rs.account=g.account`,uid,uid).map(row=>[row.id,row]));
    for (const row of rows) {
      row.business = official.has(row.id);
      if (row.business) {
        const settings=official.get(row.id);
        row.businessAccount=settings.account;
        row.businessMode=settings.mode;
        row.memberReceipts=!!settings.member_receipts;
      }
    }
    return rows;
  }

  const extension = {raw:memberAssetRoute,decorate};
  function referencedAssetSql(alias='business_assets') {
    return `EXISTS (SELECT 1 FROM business_campaigns c WHERE c.account=${alias}.account
      AND json_extract(c.card,'$.image')=${alias}.id)
      OR EXISTS (SELECT 1 FROM business_menus menu,json_each(menu.items) item
        WHERE menu.account=${alias}.account AND json_extract(item.value,'$.image')=${alias}.id)
      OR EXISTS (SELECT 1 FROM business_menu_settings setting
        WHERE setting.account=${alias}.account AND setting.background=${alias}.id)`;
  }
  function sweep() {
    if (sweeping) return sweeping;
    sweeping = (async()=>{
      const now = Date.now();
      store.run('DELETE FROM business_previews WHERE expires<=?',now);
      const canDeleteExternal = typeof media?.delete === 'function' ? 1 : 0;
      const candidates = store.all(`SELECT id,ready FROM business_assets
        WHERE (ready=2 OR (ready IN (0,1) AND created<?))
          AND (body IS NOT NULL OR ?=1)
          AND NOT (${referencedAssetSql()}) LIMIT 20`,now-orphanLifetime,canDeleteExternal);
      for (const candidate of candidates) {
        const claimed = store.get(`UPDATE business_assets SET ready=2 WHERE id=? AND ready=?
          AND NOT (${referencedAssetSql()}) RETURNING body IS NULL AS external`,candidate.id,candidate.ready);
        if (!claimed) continue;
        try {
          if (claimed.external) await media.delete(candidate.id);
          store.run(`DELETE FROM business_assets WHERE id=? AND ready=2
            AND NOT (${referencedAssetSql()})`,candidate.id);
        } catch { /* The provider may already be cleaning up. Never make the row usable again. */ }
      }
    })().finally(()=>{ sweeping=null; });
    return sweeping;
  }
  async function runDue(now=Date.now()) {
    const due = store.all(`SELECT campaign FROM business_campaign_schedules
      WHERE state='scheduled' AND scheduled_at<=? ORDER BY scheduled_at,campaign LIMIT 20`,now);
    let processed = 0;
    for (const item of due) {
      const result = deliverScheduled(item.campaign,now);
      if (result.state !== 'skip') processed++;
    }
    await flushOutbox();
    return {processed,next:nextScheduledAt()};
  }
  function nextScheduledAt() {
    if (store.get('SELECT 1 FROM business_delivery_outbox WHERE published=0 LIMIT 1')) return Date.now()+1_000;
    return store.get(`SELECT min(scheduled_at) AS at FROM business_campaign_schedules
      WHERE state='scheduled'`)?.at ?? null;
  }
  function cancelClosedGroupSchedules(room) {
    store.transaction(()=>{
      const scheduled=store.all(`SELECT c.id,s.scheduled_by FROM business_campaign_schedules s
        JOIN business_campaigns c ON c.id=s.campaign JOIN operator_groups g ON g.account=c.account
        WHERE g.room=? AND s.state='scheduled'`,room);
      for (const row of scheduled) {
        const audience=parsed(store.get('SELECT audience FROM business_campaigns WHERE id=?',row.id)?.audience,{});
        if (audience.kind==='group' && audience.room===room) failSchedule(row,'group_closed',Date.now());
      }
    });
  }
  const setRoomClosedGuard=guard=>{ closedGroup=typeof guard==='function'?guard:()=>false; };
  const setPauseGuard = guard => { pausedAccount = typeof guard === 'function' ? guard : () => false; };
  const setPublisher = value => { publisher = typeof value === 'function' ? value : null; };
  const setScheduler = value => { scheduler = typeof value === 'function' ? value : null; };
  return {
    manageRoute,memberRoute,decorateInbox,extension,sweep,runDue,nextScheduledAt,
    setPauseGuard,setRoomClosedGuard,cancelClosedGroupSchedules,setPublisher,setScheduler,imageEnabled
  };
}
