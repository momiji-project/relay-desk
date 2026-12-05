import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const [action, pathname, origin] = process.argv.slice(2);
const passphrase = process.env.RELAY_BACKUP_PASSPHRASE;
if (!pathname || !['export','decrypt'].includes(action) || !passphrase || passphrase.length<16) {
  throw new Error('Use export <encrypted-file> <https-origin> or decrypt <encrypted-file>. Set RELAY_BACKUP_PASSPHRASE (16 or more characters).');
}
const key = salt => scryptSync(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
const enc = bytes => bytes.toString('base64url');
const dec = value => Buffer.from(value,'base64url');

if (action === 'decrypt') {
  const backup = JSON.parse(await readFile(pathname,'utf8'));
  if (backup.version !== 1) throw new Error('Unsupported backup format.');
  const cipher = createDecipheriv('aes-256-gcm',key(dec(backup.salt)),dec(backup.iv));
  cipher.setAuthTag(dec(backup.tag));
  process.stdout.write(Buffer.concat([cipher.update(dec(backup.contents)),cipher.final()]));
} else {
  const endpoint = new URL('/api/ops/contact-export',origin);
  const exportKey = process.env.RECOVERY_EXPORT_KEY;
  if (endpoint.protocol!=='https:' || !exportKey || exportKey.length<32) throw new Error('HTTPS and RECOVERY_EXPORT_KEY are required.');
  const invalid = () => new Error('Export returned invalid or incomplete data. No backup was written.');
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const validEmail = value => typeof value === 'string' && value.length<=254 && value===value.trim() &&
    value===value.toLowerCase() && emailPattern.test(value);
  const newer = (value,after) => Buffer.compare(Buffer.from(value),Buffer.from(after))>0;
  const timestamp = value => Number.isSafeInteger(value) && value>0;
  const consentTimestamp = value => value===null || timestamp(value);
  const readPage = async response => {
    if (response.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json' || !response.body) throw invalid();
    const chunks = [];
    let size = 0;
    const reader = response.body.getReader();
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size>256*1024) {
        await reader.cancel();
        throw invalid();
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  };
  const validatePage = (data,after) => {
    if (!data || typeof data!=='object' || Array.isArray(data) || !Array.isArray(data.items) ||
        data.items.length>250 || (after && !data.items.length) ||
        (data.next!==null && !validEmail(data.next))) throw invalid();
    const items = [];
    let last = after;
    for (const item of data.items) {
      if (!item || typeof item!=='object' || Array.isArray(item) || !validEmail(item.email) || !newer(item.email,last) ||
          ![0,1].includes(item.outage) || ![0,1].includes(item.updates) || (!item.outage && item.outage_at!==null) ||
          (!item.updates && item.updates_at!==null) || !consentTimestamp(item.outage_at) ||
          !consentTimestamp(item.updates_at) || !timestamp(item.verified_at) || !timestamp(item.updated) ||
          (!item.outage && !item.updates)) throw invalid();
      items.push({email:item.email,outage:item.outage,updates:item.updates,verified_at:item.verified_at,
        outage_at:item.outage_at,updates_at:item.updates_at,updated:item.updated});
      last = item.email;
    }
    if (data.next!==null && (items.length!==250 || data.next!==last)) throw invalid();
    return {items,next:data.next};
  };
  const items = [];
  let after = '';
  for (let page=0; page<80; page++) {
    const response = await fetch(endpoint,{
      headers:{Authorization:'Bearer '+exportKey},redirect:'error',signal:AbortSignal.timeout(10000)
    });
    if (response.status!==200) throw new Error('Export refused: '+response.status+'. No backup was written.');
    let data;
    try { data = validatePage(await readPage(response),after); }
    catch { throw invalid(); }
    items.push(...data.items);
    if (data.next===null) {
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key(salt),iv);
      const contents = Buffer.concat([cipher.update(JSON.stringify({exportedAt:new Date().toISOString(),items})),cipher.final()]);
      const backup = {version:1,salt:enc(salt),iv:enc(iv),tag:enc(cipher.getAuthTag()),contents:enc(contents)};
      const pending=await mkdtemp(join(dirname(pathname),'.towanote-backup-'));
      try {
        const tempFile=join(pending,'encrypted');
        await writeFile(tempFile,JSON.stringify(backup)+'\n',{flag:'wx',mode:0o600});
        await link(tempFile,pathname);
      } catch (error) {
        if (error?.code==='EEXIST') throw new Error('Backup destination already exists. No file was overwritten.');
        throw error;
      } finally {
        await rm(pending,{recursive:true,force:true});
      }
      process.stdout.write(`Saved encrypted backup with ${items.length} contacts.\n`);
      break;
    }
    if (page===79) throw new Error('Export was incomplete. No backup was written.');
    after = data.next;
    endpoint.searchParams.set('after',after);
    await new Promise(resolve=>setTimeout(resolve,3500));
  }
}
