import { createHash } from 'node:crypto';

const hour = 60 * 60 * 1000;
const requestRetention = 7 * 24 * hour;
const memberLimit = 5;
const workspaceLimit = 100;
const pathName = '/api/support/contact';
const subject = 'TowaNote お問い合わせ';
const categories = new Set(['general','account','billing','bug','safety','other']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const unsafeControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

const digest = value => createHash('sha256').update(value).digest('hex');

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS support_contact_requests (
    actor TEXT NOT NULL, request_id TEXT NOT NULL, content_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('sending','failed','sent')),
    created INTEGER NOT NULL, updated INTEGER NOT NULL,
    PRIMARY KEY (actor,request_id))`);
  store.run('CREATE INDEX IF NOT EXISTS support_contact_request_expiry ON support_contact_requests(updated)');
  store.run(`CREATE TABLE IF NOT EXISTS support_contact_rates (
    scope TEXT PRIMARY KEY, expires INTEGER NOT NULL, count INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS support_contact_rate_expiry ON support_contact_rates(expires)');
}

function reserve(store,scope,limit,now) {
  return store.get(`INSERT INTO support_contact_rates(scope,expires,count) VALUES (?,?,1)
    ON CONFLICT(scope) DO UPDATE SET
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END,
      count=CASE WHEN expires<=? THEN 1 ELSE count+1 END
    WHERE expires<=? OR count<?
    RETURNING count`,scope,now+hour,now,now,now,limit);
}

function cleanInput(data,requireThat) {
  requireThat(data && typeof data === 'object' && !Array.isArray(data),400,
    'お問い合わせ内容を確認してください。');
  const keys = Object.keys(data).sort();
  requireThat(keys.length === 3 && keys[0] === 'body' && keys[1] === 'category' &&
    keys[2] === 'idempotencyKey',400,'お問い合わせ内容を確認してください。');
  requireThat(typeof data.category === 'string' && categories.has(data.category),400,
    'お問い合わせの種類を選択してください。');
  requireThat(typeof data.body === 'string',400,'お問い合わせ内容を入力してください。');
  const body = data.body.replace(/\r\n?/g,'\n').trim();
  requireThat(body.length > 0 && Array.from(body).length <= 2000 && !unsafeControls.test(body),400,
    'お問い合わせ内容は2000文字以内で入力してください。');
  requireThat(typeof data.idempotencyKey === 'string' && uuidPattern.test(data.idempotencyKey),400,
    'お問い合わせを最初からやり直してください。');
  return {category:data.category,body,idempotencyKey:data.idempotencyKey.toLowerCase()};
}

export function createSupportContact({store,recipient,sendMail,demo=false}={}) {
  prepare(store);
  const destination = typeof recipient === 'string' ? recipient.trim().toLowerCase() : '';
  const available = demo || (emailPattern.test(destination) && destination.length <= 254 &&
    typeof sendMail === 'function');

  return {
    available,
    async route({path,method,user,req,res,input,json,requireThat}) {
      if (path !== pathName) return false;
      requireThat(method === 'POST',405,'この操作には対応していません。');
      requireThat(available,503,'お問い合わせを送信できません。時間をおいてお試しください。');
      requireThat(typeof user?.id === 'string' && user.id.length > 0 && user.id.length <= 256,401,
        'ログインしてください。');
      const data = cleanInput(await input(req),requireThat);
      const now = Date.now();
      const actor = digest('support-contact-member\0'+user.id);
      const contentHash = digest(data.category+'\0'+data.body);
      const reservation = store.transaction(() => {
        store.run('DELETE FROM support_contact_rates WHERE expires<=?',now);
        store.run('DELETE FROM support_contact_requests WHERE updated<?',now-requestRetention);
        const current = store.get(`SELECT content_hash AS contentHash,state
          FROM support_contact_requests WHERE actor=? AND request_id=?`,actor,data.idempotencyKey);
        if (current) {
          requireThat(current.contentHash === contentHash,409,
            '同じ送信識別子で異なる内容は送信できません。');
          if (current.state === 'sent') return 'duplicate';
          requireThat(current.state === 'failed',409,
            '送信結果を確認中です。同じお問い合わせが重複しないよう、再送を保留しています。');
        }
        const member = reserve(store,'member:'+actor,memberLimit,now);
        const workspace = reserve(store,'workspace',workspaceLimit,now);
        requireThat(member && workspace,429,
          'お問い合わせの送信が続いています。時間をおいてお試しください。');
        store.run(`INSERT INTO support_contact_requests
          (actor,request_id,content_hash,state,created,updated) VALUES (?,?,?,'sending',?,?)
          ON CONFLICT(actor,request_id) DO UPDATE SET state='sending',updated=excluded.updated`,
          actor,data.idempotencyKey,contentHash,now,now);
        return 'send';
      });
      if (reservation === 'duplicate') {
        json(res,200,{ok:true,simulated:!!demo,duplicate:true});
        return true;
      }
      try {
        if (!demo) await sendMail({
          to:destination,
          subject,
          text:data.category+'\n\n'+data.body,
          idempotencyKey:'support-contact-'+actor+'-'+data.idempotencyKey
        });
        store.run(`UPDATE support_contact_requests SET state='sent',updated=?
          WHERE actor=? AND request_id=? AND content_hash=?`,
          Date.now(),actor,data.idempotencyKey,contentHash);
      } catch (error) {
        // A transport failure may have happened after the provider accepted the email.
        if (error?.confirmedNotSent===true) {
          store.run(`UPDATE support_contact_requests SET state='failed',updated=?
            WHERE actor=? AND request_id=? AND content_hash=?`,
            Date.now(),actor,data.idempotencyKey,contentHash);
          requireThat(false,503,'お問い合わせを送信できませんでした。時間をおいて再試行してください。');
        }
        requireThat(false,503,'お問い合わせの送信結果を確認できませんでした。同じ内容の再送は保留しています。');
      }
      json(res,200,{ok:true,simulated:!!demo,duplicate:false});
      return true;
    }
  };
}
