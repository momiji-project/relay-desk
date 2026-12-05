import { findChatTheme } from './public/chat-themes.js';
import { findChatWallpaper } from './public/chat-wallpapers.js';

const globalFields=Object.freeze(['theme','color','wallpaper','tutorial']);
const roomFields=Object.freeze(['color','wallpaper']);
const tutorialValues=new Set(['intro','hidden']);

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS conversation_global_appearance (
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT, color TEXT, wallpaper TEXT,
    tutorial TEXT CHECK (tutorial IS NULL OR tutorial IN ('intro','hidden')),
    updated INTEGER NOT NULL
  )`);
  store.run(`CREATE TABLE IF NOT EXISTS conversation_personal_appearance (
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    color TEXT, wallpaper TEXT, updated INTEGER NOT NULL,
    PRIMARY KEY(uid,room)
  )`);
  store.run(`CREATE TABLE IF NOT EXISTS conversation_shared_appearance (
    room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    color TEXT, wallpaper TEXT, updated INTEGER NOT NULL
  )`);
}

function cleanPatch(data,fields,requireThat) {
  requireThat(data && typeof data==='object' && !Array.isArray(data),400,
    '見た目の設定を確認してください。');
  const keys=Object.keys(data);
  requireThat(keys.length>0 && keys.every(key=>fields.includes(key)),400,
    '変更する見た目の設定を選び直してください。');
  const patch={};
  for (const key of keys) {
    const value=data[key];
    if (key==='theme' || key==='color') {
      requireThat(value===null || !!findChatTheme(value),400,'カラーテーマを選び直してください。');
    } else if (key==='wallpaper') {
      requireThat(value===null || !!findChatWallpaper(value),400,'壁紙を選び直してください。');
    } else if (key==='tutorial') {
      requireThat(value===null || tutorialValues.has(value),400,'チュートリアル設定を確認してください。');
    }
    patch[key]=value;
  }
  return patch;
}

function value(row,fields) {
  return Object.fromEntries(fields.map(field=>[field,row?.[field] ?? null]));
}

function patchRow(store,table,keyFields,keyValues,patch) {
  const changed=Object.keys(patch);
  const columns=[...keyFields,...changed,'updated'];
  const updates=[...changed.map(field=>`${field}=excluded.${field}`),'updated=excluded.updated'];
  store.run(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})
    ON CONFLICT(${keyFields.join(',')}) DO UPDATE SET ${updates.join(',')}`,
    ...keyValues,...changed.map(field=>patch[field]),Date.now());
}

function roomRows(store,table,uid,ids) {
  if (!ids.length) return [];
  const placeholders=ids.map(()=>'?').join(',');
  if (uid===undefined) {
    return store.all(`SELECT room,color,wallpaper FROM ${table} WHERE room IN (${placeholders})`,...ids);
  }
  return store.all(`SELECT room,color,wallpaper FROM ${table}
    WHERE uid=? AND room IN (${placeholders})`,uid,...ids);
}

export function createConversationAppearance(store) {
  prepare(store);

  function global(uid) {
    return value(store.get(`SELECT theme,color,wallpaper,tutorial
      FROM conversation_global_appearance WHERE uid=?`,uid),globalFields);
  }

  function setGlobal(uid,data,requireThat) {
    const patch=cleanPatch(data,globalFields,requireThat);
    requireThat(store.get('SELECT 1 FROM users WHERE id=?',uid),404,'アカウントが見つかりません。');
    patchRow(store,'conversation_global_appearance',['uid'],[uid],patch);
    return global(uid);
  }

  function initializeTutorial(uid) {
    store.run(`INSERT INTO conversation_global_appearance(uid,tutorial,updated) VALUES (?,'intro',?)
      ON CONFLICT(uid) DO UPDATE SET tutorial=excluded.tutorial,updated=excluded.updated
      WHERE conversation_global_appearance.tutorial IS NULL`,uid,Date.now());
  }

  function getRoom(uid,room) {
    return {
      personal:value(store.get(`SELECT color,wallpaper FROM conversation_personal_appearance
        WHERE uid=? AND room=?`,uid,room),roomFields),
      shared:value(store.get(`SELECT color,wallpaper FROM conversation_shared_appearance
        WHERE room=?`,room),roomFields)
    };
  }

  function setPersonal(uid,room,data,requireThat) {
    const patch=cleanPatch(data,roomFields,requireThat);
    requireThat(store.get('SELECT 1 FROM users WHERE id=?',uid),404,'アカウントが見つかりません。');
    requireThat(store.get('SELECT 1 FROM rooms WHERE id=?',room),404,'会話が見つかりません。');
    patchRow(store,'conversation_personal_appearance',['uid','room'],[uid,room],patch);
    return getRoom(uid,room);
  }

  function setShared(room,data,requireThat) {
    const patch=cleanPatch(data,roomFields,requireThat);
    const target=store.get('SELECT kind FROM rooms WHERE id=?',room);
    requireThat(target,404,'会話が見つかりません。');
    requireThat(target.kind==='room',400,'共有の見た目はグループにのみ設定できます。');
    patchRow(store,'conversation_shared_appearance',['room'],[room],patch);
    return value(store.get(`SELECT color,wallpaper FROM conversation_shared_appearance
      WHERE room=?`,room),roomFields);
  }

  function decorateInbox(uid,rows) {
    if (!Array.isArray(rows) || rows.length===0) return rows;
    const ids=[...new Set(rows.map(row=>row?.id).filter(id=>typeof id==='string'))];
    const personal=new Map(roomRows(store,'conversation_personal_appearance',uid,ids)
      .map(row=>[row.room,value(row,roomFields)]));
    const shared=new Map(roomRows(store,'conversation_shared_appearance',undefined,ids)
      .map(row=>[row.room,value(row,roomFields)]));
    for (const row of rows) {
      row.personalAppearance=personal.get(row.id) || value(null,roomFields);
      row.sharedAppearance=shared.get(row.id) || value(null,roomFields);
    }
    return rows;
  }

  return {global,initializeTutorial,setGlobal,getRoom,setPersonal,setShared,decorateInbox};
}
