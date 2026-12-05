import { randomUUID } from 'node:crypto';
import { avatarKeys, defaultAvatar, legacyAvatarKeys } from './public/avatars.js';
export { avatarKeys };

export const schema = `
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, subject TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '', color INTEGER NOT NULL DEFAULT 0,
  avatar TEXT NOT NULL DEFAULT 'sun', share_reads INTEGER NOT NULL DEFAULT 0, share_reads_since INTEGER,
  share_group_read_names_since INTEGER,
  profile_authored INTEGER NOT NULL DEFAULT 0, UNIQUE(provider,subject)
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_avatars (
  uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE, png TEXT NOT NULL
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
  muted INTEGER NOT NULL DEFAULT 0, joined_after_mid INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(room,uid)
);
CREATE INDEX IF NOT EXISTS members_by_user ON members(uid,room);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id),
  uid TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, at INTEGER NOT NULL,
  edited INTEGER, deleted INTEGER, reply INTEGER REFERENCES messages(id)
);
CREATE INDEX IF NOT EXISTS messages_by_room ON messages(room,id);
CREATE TABLE IF NOT EXISTS message_stickers (
  mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  sticker_id TEXT NOT NULL
);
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
);
CREATE TABLE IF NOT EXISTS private_identities (
  uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_contacts (
  uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL DEFAULT '',
  verified_at INTEGER, outage INTEGER NOT NULL DEFAULT 0,
  outage_at INTEGER, updates INTEGER NOT NULL DEFAULT 0,
  updates_at INTEGER, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS contact_verifications (
  uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL,
  salt TEXT NOT NULL, code_hash TEXT NOT NULL, expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);`;

export class ChatStore {
  prepareIdentity() {
    const columns = new Set(this.all('PRAGMA table_info(users)').map(column => column.name));
    const addedAvatar = !columns.has('avatar');
    if (addedAvatar) this.run("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT 'sun'");
    if (!columns.has('share_reads')) this.run('ALTER TABLE users ADD COLUMN share_reads INTEGER NOT NULL DEFAULT 0');
    if (!columns.has('share_reads_since')) this.run('ALTER TABLE users ADD COLUMN share_reads_since INTEGER');
    if (!columns.has('share_group_read_names_since')) {
      this.run('ALTER TABLE users ADD COLUMN share_group_read_names_since INTEGER');
    }
    if (!columns.has('profile_authored')) this.run('ALTER TABLE users ADD COLUMN profile_authored INTEGER NOT NULL DEFAULT 0');
    const memberColumns = new Set(this.all('PRAGMA table_info(members)').map(column => column.name));
    if (!memberColumns.has('joined_after_mid')) {
      this.run('ALTER TABLE members ADD COLUMN joined_after_mid INTEGER NOT NULL DEFAULT 0');
    }
    this.run(`CREATE TABLE IF NOT EXISTS private_identities (
      uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL)`);
    this.run(`CREATE TABLE IF NOT EXISTS user_contacts (
      uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL DEFAULT '', verified_at INTEGER,
      outage INTEGER NOT NULL DEFAULT 0, outage_at INTEGER,
      updates INTEGER NOT NULL DEFAULT 0, updates_at INTEGER, updated INTEGER NOT NULL)`);
    const contactColumns = new Set(this.all('PRAGMA table_info(user_contacts)').map(column => column.name));
    if (!contactColumns.has('outage_at')) this.run('ALTER TABLE user_contacts ADD COLUMN outage_at INTEGER');
    if (!contactColumns.has('updates_at')) this.run('ALTER TABLE user_contacts ADD COLUMN updates_at INTEGER');
    this.run(`INSERT OR IGNORE INTO metadata(key,value)
      VALUES ('contact_export_revision','00000000000000000000000000000000')`);
    this.run(`CREATE TRIGGER IF NOT EXISTS contact_export_revision_insert
      AFTER INSERT ON user_contacts
      WHEN NEW.verified_at IS NOT NULL AND (NEW.outage=1 OR NEW.updates=1)
      BEGIN
        UPDATE metadata SET value=lower(hex(randomblob(16)))
          WHERE key='contact_export_revision';
      END`);
    this.run(`CREATE TRIGGER IF NOT EXISTS contact_export_revision_delete
      AFTER DELETE ON user_contacts
      WHEN OLD.verified_at IS NOT NULL AND (OLD.outage=1 OR OLD.updates=1)
      BEGIN
        UPDATE metadata SET value=lower(hex(randomblob(16)))
          WHERE key='contact_export_revision';
      END`);
    this.run(`CREATE TRIGGER IF NOT EXISTS contact_export_revision_update
      AFTER UPDATE ON user_contacts
      WHEN ((OLD.verified_at IS NOT NULL AND (OLD.outage=1 OR OLD.updates=1))
        OR (NEW.verified_at IS NOT NULL AND (NEW.outage=1 OR NEW.updates=1)))
        AND NOT (NEW.email IS OLD.email
          AND NEW.verified_at IS OLD.verified_at
          AND NEW.outage IS OLD.outage
          AND NEW.outage_at IS OLD.outage_at
          AND NEW.updates IS OLD.updates
          AND NEW.updates_at IS OLD.updates_at
          AND NEW.updated IS OLD.updated)
      BEGIN
        UPDATE metadata SET value=lower(hex(randomblob(16)))
          WHERE key='contact_export_revision';
      END`);
    this.run(`CREATE TABLE IF NOT EXISTS contact_verifications (
      uid TEXT PRIMARY KEY REFERENCES users(id), email TEXT NOT NULL, salt TEXT NOT NULL,
      code_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`);
    this.transaction(() => {
      // Previous versions could verify a contact from the sign-in provider. Require separate verification.
      this.run(`UPDATE user_contacts SET verified_at=NULL,
        email=CASE WHEN outage=1 OR updates=1 THEN email ELSE '' END
        WHERE EXISTS (SELECT 1 FROM private_identities identity
          WHERE identity.uid=user_contacts.uid AND identity.email=user_contacts.email)`);
      this.run('DELETE FROM private_identities');
      this.run("UPDATE users SET profile_authored=1 WHERE provider='demo'");
      this.run("UPDATE users SET name='' WHERE provider<>'demo' AND profile_authored=0");
      if (addedAvatar) this.run(`UPDATE users SET avatar=CASE color
        WHEN 0 THEN 'sun' WHEN 1 THEN 'leaf' WHEN 2 THEN 'wave' WHEN 3 THEN 'plum'
        WHEN 4 THEN 'sky' WHEN 5 THEN 'rose' ELSE 'slate' END WHERE provider='demo'`);
      this.run(`UPDATE users SET avatar=CASE color
        WHEN 0 THEN 'sun' WHEN 1 THEN 'leaf' WHEN 2 THEN 'wave' WHEN 3 THEN 'plum'
        WHEN 4 THEN 'sky' WHEN 5 THEN 'rose' ELSE 'slate' END
        WHERE avatar IS NULL OR (avatar NOT IN (${avatarKeys.map(() => '?').join(',')})
          AND NOT EXISTS (SELECT 1 FROM profile_avatars WHERE uid=users.id AND id=users.avatar))`, ...avatarKeys);
    });
  }
  user(provider, subject) {
    const id = randomUUID();
    return this.transaction(() => {
      this.run(`INSERT OR IGNORE INTO users(id,provider,subject,name,color,avatar,share_reads,share_reads_since,profile_authored)
        VALUES (?,?,?,'',?,?,0,NULL,0)`, id, provider, subject, Number.parseInt(id.slice(0, 2), 16) % 6, defaultAvatar);
      return this.get(`SELECT id,name,avatar,share_reads,share_reads_since,share_group_read_names_since,
        profile_authored,provider
        FROM users WHERE provider=? AND subject=?`, provider, subject);
    });
  }
  createRoom(owner, title, description, initialize) {
    const id = randomUUID();
    this.transaction(() => {
      this.run("INSERT INTO rooms(id,kind,title,description,owner,created) VALUES (?,'room',?,?,?,?)",
        id, title, description, owner, Date.now());
      this.run('INSERT INTO members(room,uid) VALUES (?,?)', id, owner);
      initialize?.(id);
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
      coalesce(p.name,r.title) AS title, p.avatar, p.id AS peer,
      coalesce(p.provider='official',0) AS official,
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
      sticker.sticker_id AS stickerId,
      u.name,u.avatar,u.provider='official' AS officialAuthor,p.name AS reply_name,p.avatar AS reply_avatar,
      CASE WHEN ref.deleted IS NULL AND ref.id IS NOT NULL
        THEN coalesce(nullif(substr(ref.body,1,120),''),'添付ファイル') END AS reply_body,
      EXISTS(SELECT 1 FROM pins WHERE room=m.room AND mid=m.id) AS pinned
      FROM messages m JOIN users u ON u.id=m.uid LEFT JOIN messages ref ON m.reply=ref.id AND ref.room=m.room
      LEFT JOIN message_stickers sticker ON sticker.mid=m.id
      LEFT JOIN users p ON p.id=ref.uid WHERE m.room=? AND m.id<? AND m.id>=? ORDER BY m.id DESC LIMIT ?`,
      room, before, since || 0, 51);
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
      for (const [id,name,color] of people) this.run(`INSERT INTO users
        (id,provider,subject,name,color,avatar,share_reads,share_reads_since,profile_authored)
        VALUES (?,'demo',?,?,?,?,0,NULL,1)`, id, id, name, color,legacyAvatarKeys[color]);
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
