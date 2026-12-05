import { hasRestrictedTermsFor } from './business-workflow.mjs';

const modes = new Set(['chat','broadcast']);

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_settings (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id),
    mode TEXT NOT NULL CHECK (mode IN ('chat','broadcast')) DEFAULT 'chat',
    greeting_enabled INTEGER NOT NULL DEFAULT 0,
    greeting TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS business_greetings (
    account TEXT NOT NULL REFERENCES operator_accounts(id),
    member TEXT NOT NULL REFERENCES users(id), room TEXT NOT NULL REFERENCES rooms(id),
    mid INTEGER REFERENCES messages(id), created INTEGER NOT NULL,
    PRIMARY KEY(account,member))`);
}

export function businessAccountMode(store,account) {
  return store.get('SELECT mode FROM business_settings WHERE account=?',account)?.mode || 'chat';
}

export function refreshBusinessRooms(store,account,uid,notify) {
  if (typeof notify!=='function') return;
  for (const {room} of store.all(`SELECT room FROM operator_groups WHERE account=?
    UNION SELECT room FROM operator_threads WHERE account=? LIMIT 250`,account,account)) notify(room,uid);
}

function setting(store,account) {
  const row=store.get('SELECT mode,greeting_enabled,greeting FROM business_settings WHERE account=?',account);
  return {
    mode:row?.mode || 'chat',
    greetingEnabled:!!row?.greeting_enabled,
    greeting:row?.greeting || ''
  };
}

function linkedAccount(store,room) {
  return store.get(`SELECT account FROM operator_threads WHERE room=?
    UNION ALL SELECT account FROM operator_groups WHERE room=? LIMIT 1`,room,room)?.account || '';
}

export function createBusinessSettings({store}={}) {
  prepare(store);

  async function manageRoute({path,method,req,input,res,json,requireThat,account,member,currentAgain,notify}) {
    const endpoint='/api/manage/accounts/'+account+'/settings';
    if (path!==endpoint) return false;
    if (method==='GET') {
      json(res,200,setting(store,account));
      return true;
    }
    requireThat(method==='PATCH',405,'この操作には対応していません。');
    requireThat(['owner','admin'].includes(member.role),403,'この操作を行う権限がありません。');
    const data=await input(req);
    requireThat(data && typeof data==='object' && !Array.isArray(data),400,'設定を確認してください。');
    requireThat(modes.has(data.mode),400,'チャットモードを確認してください。');
    requireThat(typeof data.greetingEnabled==='boolean',400,'あいさつメッセージの設定を確認してください。');
    requireThat(typeof data.greeting==='string',400,'あいさつメッセージを確認してください。');
    const greeting=data.greeting.trim();
    requireThat(greeting.length<=1000 && !greeting.includes('\0'),400,
      'あいさつメッセージは1000文字以内で入力してください。');
    requireThat(!data.greetingEnabled || greeting,400,'あいさつメッセージを入力してください。');
    requireThat(!data.greetingEnabled || !hasRestrictedTermsFor(store,account,'direct',greeting),400,
      'あいさつメッセージに送信できない表現が含まれています。');
    currentAgain();
    const previous=businessAccountMode(store,account);
    store.run(`INSERT INTO business_settings(account,mode,greeting_enabled,greeting,updated) VALUES (?,?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET mode=excluded.mode,greeting_enabled=excluded.greeting_enabled,
      greeting=excluded.greeting,updated=excluded.updated`,account,data.mode,+data.greetingEnabled,greeting,Date.now());
    if (previous!==data.mode) refreshBusinessRooms(store,account,member.shadow_uid,notify);
    json(res,200,setting(store,account));
    return true;
  }

  function greetNewThread({account,member,room,uid}) {
    const current=setting(store,account);
    if (!current.greetingEnabled || !current.greeting || hasRestrictedTermsFor(store,account,'direct',current.greeting)) return null;
    const claimed=store.get(`INSERT INTO business_greetings(account,member,room,mid,created)
      VALUES (?,?,?,NULL,?) ON CONFLICT(account,member) DO NOTHING RETURNING account`,
    account,member,room,Date.now());
    if (!claimed) return null;
    const at=Date.now();
    const message=store.get('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?) RETURNING id',
      room,uid,current.greeting,at);
    store.run('UPDATE business_greetings SET mid=? WHERE account=? AND member=?',message.id,account,member);
    return {room,mid:message.id};
  }

  function requireChat(room,requireThat) {
    const account=linkedAccount(store,room);
    if (account && businessAccountMode(store,account)==='broadcast') {
      requireThat(false,409,'この公式アカウントは現在、配信専用モードです。手動メッセージは送信できません。');
    }
  }

  const extension = {
    preparePost:({room,requireThat})=>requireChat(room,requireThat),
    edited:({room})=>{
      const account=linkedAccount(store,room);
      if (account && businessAccountMode(store,account)==='broadcast') {
        const error=new Error('この公式アカウントは現在、配信専用モードです。手動メッセージは編集できません。');
        error.status=409;
        throw error;
      }
    }
  };

  return {manageRoute,greetNewThread,extension};
}
