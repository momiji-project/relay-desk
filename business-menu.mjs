import { menuLayoutForCount, menuLayouts } from './public/menu-layouts.js';

export function prepareBusinessMenu(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_menu_settings (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id), title TEXT NOT NULL,
    layout TEXT NOT NULL, background TEXT NOT NULL, enabled INTEGER NOT NULL,
    open_by_default INTEGER NOT NULL, starts INTEGER, ends INTEGER)`);
}

export function readBusinessMenu(store, account, includeInactive=false, now=Date.now()) {
  const saved = store.get('SELECT items FROM business_menus WHERE account=?',account);
  const settings = store.get('SELECT * FROM business_menu_settings WHERE account=?',account);
  const items = (saved ? JSON.parse(saved.items) : []).map(item=>({...item,
    action:item.action || (item.url ? 'link' : 'none'),text:item.text || ''}));
  const enabled = settings ? !!settings.enabled : !!items.length;
  const startsAt = settings?.starts ?? null;
  const endsAt = settings?.ends ?? null;
  const active = enabled && (!startsAt || now>=startsAt) && (!endsAt || now<endsAt);
  if (!includeInactive && !active) return {items:[],enabled:false};
  return {
    items,title:settings?.title || '公式メニュー', layout:settings?.layout || menuLayoutForCount(items.length),
    background:settings?.background || '', enabled, openByDefault:!!settings?.open_by_default,
    ...(includeInactive ? {startsAt,endsAt,active} : {})
  };
}

export function validateBusinessMenu({data,account,store,requireThat,optionalText,webUrl}) {
  requireThat(data && Array.isArray(data.items) && data.items.length<=6,400,'メニューは6エリア以内で設定してください。');
  const legacy = data.layout===undefined;
  const layout = legacy ? menuLayoutForCount(data.items.length) : data.layout;
  requireThat(typeof layout==='string' && Object.hasOwn(menuLayouts,layout),400,'レイアウトを選択してください。');
  requireThat((legacy && !data.items.length) || data.items.length===menuLayouts[layout].count,400,
    '選んだレイアウトの各エリアを設定してください。');
  requireThat(data.enabled===undefined || typeof data.enabled==='boolean',400,'公開設定を確認してください。');
  requireThat(data.openByDefault===undefined || typeof data.openByDefault==='boolean',400,'初期表示を選択してください。');
  const asset = value=>{
    const id = optionalText(value,64,requireThat,'画像');
    requireThat(!id || (/^[\w-]{1,64}$/.test(id) && store.get(
      'SELECT 1 FROM business_assets WHERE id=? AND account=? AND ready=1',id,account)),404,'画像が見つかりません。');
    return id;
  };
  const items = data.items.map(item=>{
    requireThat(item && typeof item==='object' && !Array.isArray(item),400,'エリアの設定を確認してください。');
    const action = item.action ?? 'link';
    const label = optionalText(item.label,40,requireThat,'エリア名');
    requireThat(['link','text','none'].includes(action),400,'エリアのアクションを選択してください。');
    requireThat(action==='none' || label,400,'操作できるエリアにはエリア名を入力してください。');
    const url = action==='link' ? webUrl(item.url,requireThat) : '';
    const text = action==='text' ? optionalText(item.text,500,requireThat,'入力するメッセージ') : '';
    requireThat(action!=='link' || url,400,'エリアのリンクを入力してください。');
    requireThat(action!=='text' || text,400,'入力するメッセージを入力してください。');
    return {action,label,url,text,image:asset(item.image),alt:optionalText(item.alt,160,requireThat,'画像の説明')};
  });
  const date = value=>{
    if (value===null || value===undefined) return null;
    requireThat(Number.isSafeInteger(value) && value>0 && value<8_640_000_000_000_000,400,'公開日時を確認してください。');
    return value;
  };
  const startsAt = date(data.startsAt);
  const endsAt = date(data.endsAt);
  requireThat(!startsAt || !endsAt || endsAt>startsAt,400,'公開終了は開始より後にしてください。');
  return {items,layout,title:optionalText(data.title,30,requireThat,'メニューの表示名') || '公式メニュー',
    background:asset(data.background),enabled:data.enabled ?? !!items.length,
    openByDefault:!!data.openByDefault,startsAt,endsAt};
}

export function writeBusinessMenu(store,account,value,now=Date.now()) {
  store.transaction(()=>{
    store.run(`INSERT INTO business_menus(account,items,updated) VALUES (?,?,?)
      ON CONFLICT(account) DO UPDATE SET items=excluded.items,updated=excluded.updated`,
    account,JSON.stringify(value.items),now);
    store.run(`INSERT INTO business_menu_settings VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET title=excluded.title,layout=excluded.layout,background=excluded.background,
      enabled=excluded.enabled,open_by_default=excluded.open_by_default,starts=excluded.starts,ends=excluded.ends`,
    account,value.title,value.layout,value.background,+value.enabled,+value.openByDefault,value.startsAt,value.endsAt);
  });
}
