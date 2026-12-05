import { businessAccountMode } from './business-settings.mjs';
import { assertBusinessContent } from './business-workflow.mjs';

const idPattern=/^[\w-]{1,64}$/;

export function readPrivateQuote(store,mid) {
  const quote=store.get(`SELECT q.source_room AS room,q.source_mid AS mid,q.name,q.body,original.deleted
    FROM private_quotes q JOIN messages original ON original.id=q.source_mid WHERE q.mid=?`,mid);
  if (!quote) return undefined;
  return quote.deleted===null ? {room:quote.room,mid:quote.mid,name:quote.name,body:quote.body} :
    {room:quote.room,mid:quote.mid,name:'',body:'元の投稿は削除されました。'};
}

export function createPrivateQuotes(store) {
  store.run(`CREATE TABLE IF NOT EXISTS private_quotes (
    mid INTEGER PRIMARY KEY REFERENCES messages(id), source_room TEXT NOT NULL REFERENCES rooms(id),
    source_mid INTEGER NOT NULL REFERENCES messages(id), name TEXT NOT NULL, body TEXT NOT NULL)`);

  function source(room,mid,uid,requireThat) {
    requireThat(idPattern.test(room || '') && Number.isSafeInteger(mid) && mid>0,400,'引用する投稿を確認してください。');
    const row=store.get(`SELECT m.id,m.room,m.uid,m.body,u.name,u.provider,r.kind
      FROM messages m JOIN users u ON u.id=m.uid JOIN rooms r ON r.id=m.room
      JOIN members member ON member.room=r.id AND member.uid=? WHERE m.room=? AND m.id=? AND m.deleted IS NULL`,uid,room,mid);
    requireThat(row?.kind==='room',404,'引用する投稿は表示できません。');
    return {...row,body:[...row.body.trim()].slice(0,240).join('') || '添付のある投稿'};
  }

  function reference(room,mid,uid,requireThat) {
    const row=source(room,mid,uid,requireThat);
    requireThat(row.uid!==uid,400,'相手の投稿を選択してください。');
    const speaker=store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,row.uid);
    requireThat(speaker,404,'公開グループの参加者を確認してください。');
    const account=row.provider==='official' ? store.get(
      'SELECT a.id FROM operator_accounts a JOIN operator_groups g ON g.account=a.id WHERE g.room=? AND a.shadow_uid=?',
      room,row.uid)?.id : null;
    requireThat(row.provider!=='official' || account,404,'公式個別チャットを開けません。');
    requireThat(!account || businessAccountMode(store,account)==='chat',409,'この公式アカウントは配信専用です。');
    return {quote:{room,mid,name:row.name,body:row.body},...(account?{account}:{peer:row.uid})};
  }

  function preparePost({room,uid,data,requireThat}) {
    if (data.quote===undefined || data.quote===null) return null;
    requireThat(data.quote && typeof data.quote==='object' && !Array.isArray(data.quote),400,'引用する投稿を確認してください。');
    const original=source(data.quote.room,data.quote.mid,uid,requireThat);
    const visible=store.get(`SELECT 1 FROM rooms target JOIN members sender ON sender.room=target.id AND sender.uid=?
      JOIN members author ON author.room=target.id AND author.uid=?
      WHERE target.id=? AND target.kind='dm' AND NOT EXISTS (
        SELECT 1 FROM members receiver WHERE receiver.room=target.id AND NOT EXISTS (
          SELECT 1 FROM members shared WHERE shared.room=? AND shared.uid=receiver.uid
        )
      )`,uid,original.uid,room,original.room);
    requireThat(visible && original.uid!==uid,403,'引用した投稿は、その相手との個別チャットだけで使えます。');
    assertBusinessContent(store,room,original.body,requireThat);
    return original;
  }

  function recordPost({mid,prepared}) {
    if (prepared) store.run('INSERT INTO private_quotes VALUES (?,?,?,?,?)',mid,prepared.room,prepared.id,prepared.name,prepared.body);
  }

  function decorate({result}) {
    for (const row of result?.rows || []) if (!row.deleted) {
      const quote=readPrivateQuote(store,row.id);
      if (quote) row.quote=quote;
    }
    return result;
  }

  function deleted({mid}) {
    store.run("UPDATE private_quotes SET name='',body='' WHERE mid=? OR source_mid=?",mid,mid);
  }

  return {reference,extension:{preparePost,recordPost,decorate,deleted}};
}
