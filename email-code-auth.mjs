import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const minute = 60_000;
const challengeLifetime = 10 * minute;
const emailPattern = /^[^\s@]+@([a-z\d-]+\.)+[a-z\d-]+$/i;
const invalidCode = '確認コードが違うか、有効期限が切れています。';

export function createEmailCodeAuth({ store, key, sendMail, demo = false }) {
  const available = !demo && typeof key === 'string' && key.length >= 32 && typeof sendMail === 'function';
  const idFor = (purpose, value) => createHmac('sha256',key).update(purpose).update('\0').update(value).digest('hex');
  const challengeId = value => createHash('sha256').update(value).digest('hex');
  const codeHash = (id, code) => idFor('code',id + '\0' + code);
  if (available) {
    store.run(`CREATE TABLE IF NOT EXISTS email_login_challenges (
      id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, code_hash TEXT NOT NULL,
      expires INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0)`);
    store.run(`CREATE TABLE IF NOT EXISTS email_login_rates (
      id TEXT PRIMARY KEY, expires INTEGER NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL)`);
  }

  function reserve(id, now, duration, cap, cooldown = 0) {
    return store.get(`INSERT INTO email_login_rates (id,expires,count,last) VALUES (?,?,1,?)
      ON CONFLICT(id) DO UPDATE SET
        expires=CASE WHEN expires<=excluded.last THEN excluded.expires ELSE expires END,
        count=CASE WHEN expires<=excluded.last THEN 1 ELSE count+1 END, last=excluded.last
      WHERE expires<=excluded.last OR (count<? AND last<=excluded.last-?)
      RETURNING id`,id,now+duration,now,cap,cooldown);
  }

  async function start({req,res,input,json,requireThat,checkWorkspaceCode}) {
    const data = await input(req);
    checkWorkspaceCode(data.code);
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    requireThat(email.length <= 254 && /^[\x21-\x7e]+$/.test(email) && emailPattern.test(email),
      400,'メールアドレスを確認してください。');
    const domain = email.split('@')[1];
    requireThat(!['example.com','example.org','example.net'].includes(domain) && !domain.endsWith('.example'),
      400,'受信できるメールアドレスを入力してください。');
    const subject = idFor('account',email);
    const ip = idFor('request IP',req.socket.remoteAddress || 'unknown');
    const token = randomBytes(32).toString('base64url');
    const id = challengeId(token);
    const code = String(randomInt(0,1_000_000)).padStart(6,'0');
    const now = Date.now();
    store.transaction(() => {
      const allowed = reserve('address:'+subject,now,10*minute,4,minute) &&
        reserve('ip:'+ip,now,10*minute,15) && reserve('all',now,60*minute,300);
      requireThat(allowed,429,'確認コードの送信が続いています。しばらくしてからお試しください。');
      store.run('DELETE FROM email_login_challenges WHERE subject=?',subject);
      store.run('INSERT INTO email_login_challenges(id,subject,code_hash,expires) VALUES (?,?,?,?)',
        id,subject,codeHash(id,code),now+challengeLifetime);
    });
    try {
      await sendMail({to:email,subject:'TowaNote ログイン確認コード',
        text:`TowaNoteのログイン確認コードは ${code} です。10分以内に入力してください。`});
    } catch {
      store.run('DELETE FROM email_login_challenges WHERE id=?',id);
      requireThat(false,503,'確認メールを送れませんでした。時間をおいて再試行してください。');
    }
    return json(res,200,{challenge:token});
  }

  async function confirm({req,res,input,json,requireThat,checkWorkspaceCode,throttle,session}) {
    throttle('confirm-email:'+(req.socket.remoteAddress || 'unknown'),30);
    const data = await input(req);
    checkWorkspaceCode(data.workspaceCode);
    requireThat(typeof data.challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(data.challenge) &&
      typeof data.code === 'string' && /^\d{6}$/.test(data.code),400,invalidCode);
    const id = challengeId(data.challenge);
    const subject = store.transaction(() => {
      const challenge = store.get(`SELECT subject,code_hash,failures FROM email_login_challenges
        WHERE id=? AND expires>? AND failures<5`,id,Date.now());
      if (!challenge) return null;
      const expected = Buffer.from(challenge.code_hash,'hex');
      if (!timingSafeEqual(expected,Buffer.from(codeHash(id,data.code),'hex'))) {
        if (challenge.failures + 1 >= 5) store.run('DELETE FROM email_login_challenges WHERE id=?',id);
        else store.run('UPDATE email_login_challenges SET failures=failures+1 WHERE id=?',id);
        return null;
      }
      store.run('DELETE FROM email_login_challenges WHERE id=?',id);
      return challenge.subject;
    });
    requireThat(subject,400,invalidCode);
    const user = store.user('email-code',subject);
    session(req,res,user.id);
    return json(res,200,{ok:true});
  }

  return {
    available,
    sweep() {
      if (!available) return;
      const now = Date.now();
      store.run('DELETE FROM email_login_challenges WHERE expires<=?',now);
      store.run('DELETE FROM email_login_rates WHERE expires<=?',now);
    },
    async route(context) {
      const handler = context.path === '/api/auth/email/start' ? start :
        context.path === '/api/auth/email/confirm' ? confirm : null;
      if (!handler) return false;
      context.requireThat(context.method === 'POST',405,'この操作には対応していません。');
      context.requireThat(available,503,'メールログインは現在利用できません。');
      await handler(context);
      return true;
    }
  };
}
