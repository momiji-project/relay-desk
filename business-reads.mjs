import { refreshBusinessRooms } from './business-settings.mjs';

const visibilities = new Set(['mutual','operator-only','off']);

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_read_settings (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id),
    visibility TEXT NOT NULL CHECK (visibility IN ('mutual','operator-only','off')),
    visible_since INTEGER, updated INTEGER NOT NULL)`);
}

function row(store,account) {
  return store.get('SELECT visibility,visible_since FROM business_read_settings WHERE account=?',account);
}

export function businessReadSetting(store,account) {
  const current=row(store,account);
  return {readVisibility:current?.visibility || 'mutual'};
}

export function createBusinessReads({store}={}) {
  prepare(store);

  async function manageRoute({path,method,req,input,res,json,requireThat,account,member,currentAgain,notify}) {
    const endpoint='/api/manage/accounts/'+account+'/read-settings';
    if(path!==endpoint) return false;
    if(method==='GET') {
      json(res,200,businessReadSetting(store,account));
      return true;
    }
    requireThat(method==='PATCH',405,'この操作には対応していません。');
    requireThat(['owner','admin'].includes(member.role),403,'この操作を行う権限がありません。');
    const data=await input(req);
    requireThat(data && typeof data==='object' && !Array.isArray(data) &&
      visibilities.has(data.readVisibility),400,'既読表示の設定を確認してください。');
    currentAgain();
    const previous=row(store,account);
    const now=Date.now();
    const visibleSince=data.readVisibility==='mutual' ?
      (!previous || previous.visibility==='mutual' ? previous?.visible_since ?? 0 : now) : null;
    store.run(`INSERT INTO business_read_settings(account,visibility,visible_since,updated) VALUES (?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET visibility=excluded.visibility,
      visible_since=excluded.visible_since,updated=excluded.updated`,account,data.readVisibility,visibleSince,now);
    if ((previous?.visibility || 'mutual')!==data.readVisibility) refreshBusinessRooms(store,account,member.shadow_uid,notify);
    json(res,200,businessReadSetting(store,account));
    return true;
  }

  function businessForRoom(account,room) {
    return store.get(`SELECT a.shadow_uid FROM operator_accounts a WHERE a.id=? AND (
      EXISTS (SELECT 1 FROM operator_threads t WHERE t.account=a.id AND t.room=?) OR
      EXISTS (SELECT 1 FROM operator_groups g WHERE g.account=a.id AND g.room=?))`,account,room,room);
  }

  function operatorConversation(account,room,rows) {
    const business=businessForRoom(account,room);
    if(!business) return {rows,readVisibility:businessReadSetting(store,account).readVisibility};
    const latest=rows.at(-1)?.id;
    if(latest) store.run('UPDATE members SET seen=max(seen,?) WHERE room=? AND uid=?',latest,room,business.shadow_uid);
    const visibility=businessReadSetting(store,account).readVisibility;
    if(visibility==='off') return {rows,readVisibility:visibility};
    const decorated=rows.map(message=>{
      if(!message.official) return message;
      const people=store.all(`SELECT u.id,u.name,u.avatar FROM members m JOIN users u ON u.id=m.uid
        WHERE m.room=? AND m.uid<>? AND m.seen>=? AND u.provider<>'official'
        AND u.share_reads=1 AND u.share_reads_since IS NOT NULL AND u.share_reads_since<=?
        ORDER BY u.name,u.id`,room,business.shadow_uid,message.id,message.at);
      return people.length ? {...message,receipt:{count:people.length,people}} : message;
    });
    return {rows:decorated,readVisibility:visibility};
  }

  function memberPolicy(room,messageAt) {
    const business=store.get(`SELECT a.id AS account,a.shadow_uid,a.name,a.shadow_uid AS id,u.avatar,
      s.visibility,s.visible_since FROM operator_accounts a JOIN users u ON u.id=a.shadow_uid
      LEFT JOIN business_read_settings s ON s.account=a.id WHERE
      EXISTS (SELECT 1 FROM operator_threads t WHERE t.account=a.id AND t.room=?) OR
      EXISTS (SELECT 1 FROM operator_groups g WHERE g.account=a.id AND g.room=?) LIMIT 1`,room,room);
    if(!business) return null;
    const visibility=business.visibility || 'mutual';
    const visibleSince=business.visible_since ?? 0;
    return {
      hidden:visibility!=='mutual' || messageAt<visibleSince,
      official:{id:business.id,name:business.name,avatar:business.avatar}
    };
  }

  return {manageRoute,operatorConversation,memberPolicy};
}
