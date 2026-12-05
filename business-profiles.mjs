import { avatarKeys } from './public/avatars.js';

const allowedAvatars = new Set(avatarKeys);
const maximumNameLength = 50;
const maximumDescriptionLength = 240;
const maximumWebsiteLength = 500;

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_public_profiles (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id) ON DELETE CASCADE,
    description TEXT NOT NULL DEFAULT '',
    website TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
  )`);
}

function cleanText(value,max,requireThat,label,{required=false}={}) {
  requireThat(typeof value==='string',400,label+'を確認してください。');
  const cleaned=value.trim();
  requireThat(!cleaned.includes('\0') && cleaned.length<=max && (!required || cleaned.length>0),400,
    label+(required?'は1文字以上':'は')+max+'文字以内で入力してください。');
  return cleaned;
}

function cleanWebsite(value,requireThat) {
  const cleaned=cleanText(value,maximumWebsiteLength,requireThat,'公式サイト');
  if(!cleaned) return '';
  requireThat(!/[\u0000-\u001f\u007f]/.test(cleaned),400,'公式サイトのURLを確認してください。');
  let website;
  try { website=new URL(cleaned); } catch { /* validated below */ }
  requireThat(website?.protocol==='https:' && website.hostname && !website.username && !website.password,
    400,'公式サイトは https:// から始まる安全なURLを入力してください。');
  requireThat(!/[\u0000-\u001f\u007f]/.test(website.href) && website.href.length<=maximumWebsiteLength,
    400,'公式サイトのURLを確認してください。');
  return website.href;
}

function publicProfile(store,account) {
  return store.get(`SELECT a.id,a.name,u.avatar,
    coalesce(profile.description,'') AS description,
    coalesce(profile.website,'') AS website,
    a.created,coalesce(profile.revision,0) AS revision
    FROM operator_accounts a JOIN users u ON u.id=a.shadow_uid
    LEFT JOIN business_public_profiles profile ON profile.account=a.id
    WHERE a.id=?`,account) || null;
}

export function createBusinessProfiles(store) {
  prepare(store);

  return {
    get(account) {
      return publicProfile(store,account);
    },

    update(account,data,requireThat) {
      requireThat(data && typeof data==='object' && !Array.isArray(data),400,'公開プロフィールを確認してください。');
      const name=cleanText(data.name,maximumNameLength,requireThat,'公開名',{required:true});
      const description=cleanText(data.description,maximumDescriptionLength,requireThat,'紹介文');
      const website=cleanWebsite(data.website,requireThat);
      requireThat(typeof data.avatar==='string' && allowedAvatars.has(data.avatar),400,
        'プロフィールアイコンを確認してください。');
      requireThat(Number.isSafeInteger(data.revision) && data.revision>=0,400,
        '公開プロフィールを再読み込みしてください。');

      return store.transaction(()=>{
        const accountRecord=store.get('SELECT shadow_uid FROM operator_accounts WHERE id=?',account);
        requireThat(accountRecord,404,'運営アカウントが見つかりません。');
        const profileRecord=store.get('SELECT revision FROM business_public_profiles WHERE account=?',account);
        const currentRevision=profileRecord?.revision || 0;
        requireThat(currentRevision===data.revision,409,
          '公開プロフィールが更新されています。再読み込みしてから保存してください。');
        const revision=currentRevision+1;
        store.run('UPDATE operator_accounts SET name=? WHERE id=?',name,account);
        store.run('UPDATE users SET name=?,avatar=?,profile_authored=1 WHERE id=?',
          name,data.avatar,accountRecord.shadow_uid);
        store.run(`INSERT INTO business_public_profiles(account,description,website,revision)
          VALUES (?,?,?,?)
          ON CONFLICT(account) DO UPDATE SET
            description=excluded.description,website=excluded.website,revision=excluded.revision`,
          account,description,website,revision);
        return publicProfile(store,account);
      });
    }
  };
}
