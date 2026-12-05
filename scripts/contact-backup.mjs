import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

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
  const items = [];
  for (let page=0; page<80; page++) {
    const response = await fetch(endpoint,{
      headers:{Authorization:'Bearer '+exportKey},redirect:'error',signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Export refused: '+response.status);
    const data = await response.json();
    items.push(...data.items);
    if (!data.next) {
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key(salt),iv);
      const contents = Buffer.concat([cipher.update(JSON.stringify({exportedAt:new Date().toISOString(),items})),cipher.final()]);
      const backup = {version:1,salt:enc(salt),iv:enc(iv),tag:enc(cipher.getAuthTag()),contents:enc(contents)};
      await writeFile(pathname,JSON.stringify(backup)+'\n',{flag:'wx',mode:0o600});
      process.stdout.write(`Saved encrypted backup with ${items.length} contacts.\n`);
      break;
    }
    if (page===79) throw new Error('Export was incomplete. No backup was written.');
    endpoint.searchParams.set('after',data.next);
    await new Promise(resolve=>setTimeout(resolve,3500));
  }
}
