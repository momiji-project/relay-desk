import { randomUUID } from 'node:crypto';

export const schema = `
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, subject TEXT NOT NULL,
  name TEXT NOT NULL, color INTEGER NOT NULL DEFAULT 0, UNIQUE(provider,subject)
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS revisions (uid TEXT PRIMARY KEY REFERENCES users(id), value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth (
  state TEXT PRIMARY KEY, provider TEXT NOT NULL, binding TEXT NOT NULL,
  verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth(expires);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('room','dm')),
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  owner TEXT REFERENCES users(id), pair TEXT UNIQUE, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  room TEXT NOT NULL REFERENCES rooms(id), uid TEXT NOT NULL REFERENCES users(id),
  seen INTEGER NOT NULL DEFAULT 0, favorite INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room,uid)
);
CREATE INDEX IF NOT EXISTS members_by_user ON members(uid,room);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id),
  uid TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, at INTEGER NOT NULL,
  edited INTEGER, deleted INTEGER, reply INTEGER REFERENCES messages(id)
);
CREATE INDEX IF NOT EXISTS messages_by_room ON messages(room,id);
CREATE TABLE IF NOT EXISTS sends (
  room TEXT NOT NULL REFERENCES rooms(id), uid TEXT NOT NULL REFERENCES users(id),
  request TEXT NOT NULL, mid INTEGER NOT NULL REFERENCES messages(id),
  PRIMARY KEY(room,uid,request)
);
CREATE TABLE IF NOT EXISTS reactions (
  mid INTEGER NOT NULL REFERENCES messages(id), uid TEXT NOT NULL REFERENCES users(id),
  emoji TEXT NOT NULL, PRIMARY KEY(mid,uid,emoji)
);
CREATE TABLE IF NOT EXISTS saved (
  uid TEXT NOT NULL REFERENCES users(id), mid INTEGER NOT NULL REFERENCES messages(id),
  PRIMARY KEY(uid,mid)
);
CREATE TABLE IF NOT EXISTS pins (
  room TEXT NOT NULL REFERENCES rooms(id), mid INTEGER NOT NULL REFERENCES messages(id),
  PRIMARY KEY(room,mid)
);`;

export class ChatStore {
  user(provider, subject, name) {
    const id = randomUUID();
    this.run('INSERT OR IGNORE INTO users VALUES (?,?,?,?,?)', id, provider, subject, name,
      Number.parseInt(id.slice(0, 2), 16) % 6);
    return this.get('SELECT id,name,color,provider FROM users WHERE provider=? AND subject=?', provider, subject);
  }
  createRoom(owner, title, description) {
    const id = randomUUID();
    this.transaction(() => {
      this.run("INSERT INTO rooms(id,kind,title,description,owner,created) VALUES (?,'room',?,?,?,?)",
        id, title, description, owner, Date.now());
      this.run('INSERT INTO members(room,uid) VALUES (?,?)', id, owner);
    });
    return id;
  }
  direct(a, b) {
    const pair = [a, b].sort().join(':');
    return this.transaction(() => {
      const existing = this.get('SELECT id FROM rooms WHERE pair=?', pair);
      if (existing) return existing.id;
      const id = randomUUID();
      this.run("INSERT INTO rooms(id,kind,title,pair,created) VALUES (?,'dm','',?,?)", id, pair, Date.now());
      this.run('INSERT INTO members(room,uid) VALUES (?,?),(?,?)', id, a, id, b);
      return id;
    });
  }
  sidebar(uid) {
    return this.all(`
      SELECT r.id,r.kind,r.description,r.owner,m.favorite,m.muted,m.seen,
      coalesce(p.name,r.title) AS title, p.color, p.id AS peer,
      (SELECT count(*) FROM members WHERE room=r.id) AS members,
      (SELECT count(*) FROM messages WHERE room=r.id AND id>m.seen AND uid<>m.uid AND deleted IS NULL) AS unread,
      coalesce((SELECT max(id) FROM messages WHERE room=r.id),0) AS latest
      FROM members m JOIN rooms r ON r.id=m.room
      LEFT JOIN members other ON r.kind='dm' AND other.room=r.id AND other.uid<>m.uid
      LEFT JOIN users p ON p.id=other.uid
      WHERE m.uid=? ORDER BY m.favorite DESC, latest DESC, r.created DESC`, uid);
  }
  messages(room, uid, before, since) {
    const results = this.all(`SELECT m.id,m.room,m.uid,m.body,m.at,m.edited,m.deleted,m.reply,
      u.name,u.color,p.name AS reply_name,CASE WHEN ref.deleted IS NULL THEN substr(ref.body,1,120) END AS reply_body,
      EXISTS(SELECT 1 FROM saved WHERE uid=? AND mid=m.id) AS saved,
      EXISTS(SELECT 1 FROM pins WHERE room=m.room AND mid=m.id) AS pinned
      FROM messages m JOIN users u ON u.id=m.uid LEFT JOIN messages ref ON m.reply=ref.id AND ref.room=m.room
      LEFT JOIN users p ON p.id=ref.uid WHERE m.room=? AND m.id<? AND m.id>=? ORDER BY m.id DESC LIMIT ?`,
      uid, room, before, since || 0, 51);
    const more = results.length === 51;
    const rows = results.slice(0, 50).reverse();
    if (rows.length) {
      const grouped = this.all(`
        SELECT r.mid,r.emoji,count(*) AS count,max(r.uid=?) AS mine
        FROM reactions r JOIN messages m ON m.id=r.mid
        WHERE m.room=? AND m.id BETWEEN ? AND ? AND m.deleted IS NULL GROUP BY r.mid,r.emoji`,
        uid, room, rows[0].id, rows.at(-1).id);
      const byMessage = new Map();
      for (const reaction of grouped) {
        if (!byMessage.has(reaction.mid)) byMessage.set(reaction.mid, []);
        byMessage.get(reaction.mid).push(reaction);
      }
      for (const row of rows) row.reactions = byMessage.get(row.id) || [];
    }
    return { rows, more };
  }
  seed() {
    if (this.get("SELECT id FROM users WHERE provider='demo' LIMIT 1")) return;
    const people = [
      ['aki','秋山 玲奈',0], ['nao','田中 直樹',1], ['mina','佐藤 美咲',2],
      ['ken','鈴木 健太',3], ['yui','高橋 結衣',4], ['sho','中村 翔',5]
    ];
    this.transaction(() => {
      for (const [id,name,color] of people) this.run("INSERT INTO users VALUES (?,'demo',?,?,?)", id, id, name, color);
      const spaces = [
        ['general','全社連絡','全チーム共通のお知らせと、業務に関する情報共有の場。','aki',people.map(p => p[0])],
        ['project','プロジェクト推進','進捗、意思決定、レビュー依頼を共有します。','nao',['aki','nao','mina','ken']],
        ['support','業務サポート','仕事の進め方やツールに関する質問をみんなで解決。','mina',['aki','mina','yui']],
        ['ideas','改善アイデア','日々の小さな改善案を、チームの仕組みに。','ken',['ken','nao']],
        ['community','交流ラウンジ','部署を越えた情報交換や自己紹介に。','yui',['yui','mina','sho']]
      ];
      for (const [id,title,description,owner,members] of spaces) {
        this.run("INSERT INTO rooms(id,kind,title,description,owner,created) VALUES (?,'room',?,?,?,?)",
          id,title,description,owner,Date.now());
        for (const member of members) this.run('INSERT INTO members(room,uid) VALUES (?,?)',id,member);
      }
      const noon = new Date();
      noon.setHours(9, 0, 0, 0);
      const add = (room, uid, body, minutes, reply = null) => this.get(
        'INSERT INTO messages(room,uid,body,at,reply) VALUES (?,?,?,?,?) RETURNING id',
        room,uid,body,+noon+minutes*60_000,reply).id;
      add('project','nao','定例資料の確認をお願いします。',5);
      add('project','mina','議題を追記しました。',12);
      add('support','yui','社内ツールについて質問があればこちらへ。',19);
      const main = add('general','nao','おはようございます。今週の全体ミーティングは木曜 14:00 からです。\n各チームの進捗は、前日 17:00 までに共有をお願いします。',21);
      add('general','mina','承知しました。デザイン側の確認事項は、今日中にプロジェクト推進ルームへまとめます。',28,main);
      add('general','ken','ありがとうございます。開発チームはリリース候補の確認を進めています。\nブロッカーが出た場合は、こちらにも共有します。',36);
      add('general','aki','了解です。資料がそろったら、当日のアジェンダをこのルームに共有します。',44);
      this.run('INSERT INTO pins VALUES (?,?)','general',main);
      for (const [id,peer,body] of [
        ['dm-nao','nao','資料の粒度について、15分ほどお話しできますか？'],
        ['dm-mina','mina','共有用の資料を見直しました。次の確認をお願いします。'],
        ['dm-ken','ken','開発の進捗をプロジェクト推進に共有します。']
      ]) {
        this.run("INSERT INTO rooms(id,kind,title,pair,created) VALUES (?,'dm','',?,?)",id,'aki:'+peer,Date.now());
        this.run('INSERT INTO members(room,uid) VALUES (?,?),(?,?)',id,'aki',id,peer);
        add(id,peer,body,2);
      }
      this.run("UPDATE members SET seen=(SELECT max(id) FROM messages WHERE room='general') WHERE room='general' AND uid='aki'");
      this.run("UPDATE members SET seen=(SELECT max(id) FROM messages WHERE room='dm-ken') WHERE room='dm-ken' AND uid='aki'");
    });
  }
}
