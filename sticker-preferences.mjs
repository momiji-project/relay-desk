import { findSticker } from './public/stickers.js';

const recentLimit = 50;

export function createStickerPreferences(store) {
  store.run(`CREATE TABLE IF NOT EXISTS sticker_favorites (
    actor TEXT NOT NULL, sticker TEXT NOT NULL, saved INTEGER NOT NULL,
    PRIMARY KEY(actor,sticker))`);
  store.run(`CREATE TABLE IF NOT EXISTS sticker_recent (
    actor TEXT NOT NULL, sticker TEXT NOT NULL, mid INTEGER NOT NULL,
    PRIMARY KEY(actor,sticker))`);
  store.run('CREATE INDEX IF NOT EXISTS sticker_recent_by_actor ON sticker_recent(actor,mid DESC)');

  function state(actor) {
    const favorites = store.all('SELECT sticker FROM sticker_favorites WHERE actor=? ORDER BY saved DESC,sticker',actor);
    const recent = store.all('SELECT sticker FROM sticker_recent WHERE actor=? ORDER BY mid DESC LIMIT ?',actor,recentLimit);
    const known = rows => rows.map(row=>row.sticker).filter(findSticker);
    return {favorites:known(favorites),recent:known(recent)};
  }

  function favorite(actor, data, requireThat) {
    requireThat(findSticker(data?.id) && typeof data.favorite==='boolean',400,'スタンプを選び直してください。');
    if (data.favorite) store.run('INSERT OR IGNORE INTO sticker_favorites VALUES (?,?,?)',actor,data.id,Date.now());
    else store.run('DELETE FROM sticker_favorites WHERE actor=? AND sticker=?',actor,data.id);
    return state(actor);
  }

  function record(actor, id, mid) {
    store.run(`INSERT INTO sticker_recent VALUES (?,?,?)
      ON CONFLICT(actor,sticker) DO UPDATE SET mid=excluded.mid WHERE excluded.mid>sticker_recent.mid`,actor,id,mid);
    store.run(`DELETE FROM sticker_recent WHERE actor=? AND mid IN (
      SELECT mid FROM sticker_recent WHERE actor=? ORDER BY mid DESC LIMIT -1 OFFSET ?)`,actor,actor,recentLimit);
  }

  return {state,favorite,record};
}
