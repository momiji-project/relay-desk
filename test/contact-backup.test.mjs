import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/contact-backup.mjs',import.meta.url));
const passphrase = 'test-passphrase-which-is-not-production';
const exportKey = 'test-export-key-that-is-at-least-32-characters';
const revision = 'a'.repeat(32);
const newRevision = 'b'.repeat(32);
const fixtureSource = `
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { readdir,readFile } from 'node:fs/promises';
import { dirname,join } from 'node:path';
const pages=JSON.parse(Buffer.from(process.env.CONTACT_BACKUP_PAGES,'base64url'));
if (process.env.MOCK_KEYCHAIN_VALUE!==undefined || process.env.MOCK_KEYCHAIN_FAIL_IF_CALLED==='1') {
  Object.defineProperty(process,'platform',{value:'darwin'});
  childProcess.execFileSync=(file,args,options)=>{
    if (process.env.MOCK_KEYCHAIN_FAIL_IF_CALLED==='1') {
      process.stderr.write('MOCK_KEYCHAIN_CALLED\\n');
      throw new Error('Keychain must not be called');
    }
    const expected=['find-generic-password','-s','org.gurank.towanote.continuity-export','-a','operator','-w'];
    if (file!=='/usr/bin/security' || JSON.stringify(args)!==JSON.stringify(expected) ||
        options.encoding!=='utf8' || options.timeout!==3000 || options.maxBuffer!==4096 ||
        JSON.stringify(options.stdio)!==JSON.stringify(['ignore','pipe','ignore'])) {
      throw new Error('Unexpected Keychain request');
    }
    return process.env.MOCK_KEYCHAIN_VALUE+'\\n';
  };
  syncBuiltinESMExports();
}
const timer=globalThis.setTimeout;
globalThis.setTimeout=(callback,delay,...args)=>timer(callback,delay===3500 ? 0 : delay,...args);
globalThis.fetch=async (input,options)=>{
  const page=pages.shift();
  if (!page) throw new Error('Unexpected fixture request');
  const url=new URL(input);
  const expected=new URLSearchParams({format:'2'});
  if (page.offset) expected.set('offset',String(page.offset));
  if (page.randomRevision) {
    const received=url.searchParams.get('revision');
    if (!/^[a-f0-9]{32}$/.test(received)) throw new Error('Expected a random revision');
    expected.set('revision',received);
  } else if (page.revision) expected.set('revision',page.revision);
  if (page.check) expected.set('check','1');
  const expectedAuthorization='Bearer '+(page.expectedCredential ?? process.env.RECOVERY_EXPORT_KEY);
  const receivedAuthorization=options.headers instanceof Headers
    ? options.headers.get('Authorization')
    : options.headers.Authorization;
  if (url.pathname!=='/api/ops/contact-export' || url.searchParams.toString()!==expected.toString() ||
      receivedAuthorization!==expectedAuthorization) {
    throw new Error('Unexpected fixture request');
  }
  if (page.check && !page.checkOnly) {
    const parent=dirname(process.argv[3]);
    const pending=(await readdir(parent)).filter(name=>name.startsWith('.towanote-backup-'));
    if (pending.length!==1) throw new Error('Check must occur after staging the encrypted file');
    const encrypted=JSON.parse(await readFile(join(parent,pending[0],'encrypted'),'utf8'));
    if (encrypted.version!==1 || typeof encrypted.contents!=='string' || encrypted.contents.includes('@')) {
      throw new Error('Invalid encrypted staging file');
    }
  }
  const body=(page.status===204 || page.emptyBody)?null:page.raw===undefined?JSON.stringify(page.body):page.raw;
  return new Response(body,{
    status:page.status||200,headers:{'Content-Type':page.contentType||'application/json'}
  });
};`;
const fixtureImport = 'data:text/javascript,'+encodeURIComponent(fixtureSource);

function runCli(args,pages=[],options={}) {
  return new Promise((resolve,reject) => {
    const env={...process.env,
      RELAY_BACKUP_PASSPHRASE:passphrase,RECOVERY_EXPORT_KEY:exportKey,
      CONTACT_BACKUP_PAGES:Buffer.from(JSON.stringify(pages)).toString('base64url'),...options.env};
    if (options.withoutPassphrase) delete env.RELAY_BACKUP_PASSPHRASE;
    if (options.withoutExportKey) delete env.RECOVERY_EXPORT_KEY;
    const child = spawn(process.execPath,['--import',fixtureImport,script,...args],{env,cwd:options.cwd});
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data',chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data',chunk => { stderr += chunk; });
    child.once('error',reject);
    child.once('close',code => resolve({code,stdout,stderr}));
  });
}

async function destination(t,name='contacts.backup') {
  const directory = await mkdtemp(join(tmpdir(),'relay-contact-backup-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  return join(directory,name);
}

function contact(number,overrides={}) {
  const stamp = 1_700_000_000_000 + number;
  const outage = number%2;
  const updates = outage ? 0 : 1;
  return {email:`user${String(number).padStart(3,'0')}@example.test`,outage,updates,verified_at:stamp,
    outage_at:outage ? (number===1 ? null : stamp) : null,updates_at:updates ? stamp : null,updated:stamp,...overrides};
}

const missing = pathname => assert.rejects(access(pathname),error => error?.code==='ENOENT');
const firstPage = (items,next=null) => ({body:{items,next,revision}});
const secondPage = (items,snapshot=revision) => ({offset:250,revision,body:{items,next:null,revision:snapshot}});
const finalCheck = {check:true,revision,status:204};

test('check verifies authorization without a passphrase, contact page, or file write',async t => {
  for (const status of [204,409]) await t.test(String(status),async inner => {
    const directory = await mkdtemp(join(tmpdir(),'relay-contact-check-'));
    inner.after(() => rm(directory,{recursive:true,force:true}));
    const checked = await runCli(['check','https://fixture.invalid'],[
      {check:true,checkOnly:true,randomRevision:true,status,emptyBody:true}
    ],{withoutPassphrase:true,cwd:directory});
    assert.equal(checked.code,0,checked.stderr);
    assert.equal(checked.stdout,'Contact backup authorization verified.\n');
    assert.deepEqual(await readdir(directory),[]);
  });
});

test('check preserves authorization errors and rejects response bodies',async t => {
  const directory = await mkdtemp(join(tmpdir(),'relay-contact-check-error-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const refused = await runCli(['check','https://fixture.invalid'],[
    {check:true,checkOnly:true,randomRevision:true,status:401,raw:'synthetic-sensitive-body'}
  ],{withoutPassphrase:true,cwd:directory});
  assert.equal(refused.code,1);
  assert.match(refused.stderr,/Check refused: 401/);
  assert.doesNotMatch(refused.stderr,/synthetic-sensitive-body/);
  const body = await runCli(['check','https://fixture.invalid'],[
    {check:true,checkOnly:true,randomRevision:true,status:409,raw:'unexpected'}
  ],{withoutPassphrase:true,cwd:directory});
  assert.equal(body.code,1);
  assert.match(body.stderr,/unexpected response body/);
  assert.doesNotMatch(body.stderr,/unexpected$/m);
  assert.deepEqual(await readdir(directory),[]);
});

test('check uses environment credential before Keychain',async () => {
  const checked = await runCli(['check','https://towanote.gurank.org'],[
    {check:true,checkOnly:true,randomRevision:true,status:409,emptyBody:true,expectedCredential:exportKey}
  ],{withoutPassphrase:true,env:{MOCK_KEYCHAIN_FAIL_IF_CALLED:'1'}});
  assert.equal(checked.code,0,checked.stderr);
  assert.doesNotMatch(checked.stderr,/MOCK_KEYCHAIN_CALLED/);
});

test('check can use the exact production Keychain item without exposing it',async () => {
  const keychainValue = 'synthetic-keychain-credential-1234567890';
  const checked = await runCli(['check','https://towanote.gurank.org'],[
    {check:true,checkOnly:true,randomRevision:true,status:409,emptyBody:true,expectedCredential:keychainValue}
  ],{withoutPassphrase:true,withoutExportKey:true,env:{MOCK_KEYCHAIN_VALUE:keychainValue}});
  assert.equal(checked.code,0,checked.stderr);
  assert.doesNotMatch(checked.stdout+checked.stderr,new RegExp(keychainValue));
});

test('check never falls back to Keychain for another origin',async () => {
  const checked = await runCli(['check','https://fixture.invalid'],[],{
    withoutPassphrase:true,withoutExportKey:true,env:{MOCK_KEYCHAIN_FAIL_IF_CALLED:'1'}
  });
  assert.equal(checked.code,1);
  assert.match(checked.stderr,/RECOVERY_EXPORT_KEY/);
  assert.doesNotMatch(checked.stderr,/MOCK_KEYCHAIN_CALLED/);
});

test('check rejects malformed origins without echoing their input',async () => {
  const malformed = 'not-an-origin-with-synthetic-secret';
  const checked = await runCli(['check',malformed],[],{withoutPassphrase:true});
  assert.equal(checked.code,1);
  assert.match(checked.stderr,/valid HTTPS origin/);
  assert.doesNotMatch(checked.stderr,new RegExp(malformed));
});

test('check rejects an invalid authorization header without exposing it',async () => {
  const invalid = 'synthetic-header-value-with-secret-12345\r\nInjected: yes';
  const checked = await runCli(['check','https://fixture.invalid'],[],{
    withoutPassphrase:true,env:{RECOVERY_EXPORT_KEY:invalid}
  });
  assert.equal(checked.code,1);
  assert.match(checked.stderr,/unsupported characters/);
  assert.doesNotMatch(checked.stderr,/synthetic-header|Injected/);
});

test('actual CLI exports and decrypts two consent pages',async t => {
  const pathname = await destination(t);
  const first = Array.from({length:250},(_,index) => contact(index));
  const second = [contact(250,{unapproved_private_field:'must not persist'})];
  const pages = [
    firstPage(first,250),
    secondPage(second),
    finalCheck
  ];
  const exported = await runCli(['export',pathname,'https://fixture.invalid'],pages);
  assert.equal(exported.code,0,exported.stderr);
  assert.match(exported.stdout,/251 contacts/);
  const encrypted = await readFile(pathname,'utf8');
  assert.doesNotMatch(encrypted,/user000@example\.test/);
  assert.equal((await stat(pathname)).mode&0o777,0o600);
  assert.deepEqual(await readdir(dirname(pathname)),[basename(pathname)]);
  const decrypted = await runCli(['decrypt',pathname]);
  assert.equal(decrypted.code,0,decrypted.stderr);
  const snapshot = JSON.parse(decrypted.stdout);
  assert.ok(Number.isFinite(Date.parse(snapshot.exportedAt)));
  assert.equal(snapshot.items.length,251);
  assert.equal(snapshot.items[1].outage_at,null,'legacy consent with an unknown timestamp is preserved');
  assert.deepEqual(Object.keys(snapshot.items.at(-1)).sort(),
    ['email','outage','outage_at','updated','updates','updates_at','verified_at']);
});

test('actual CLI accepts a valid empty snapshot',async t => {
  const pathname = await destination(t);
  const exported = await runCli(['export',pathname,'https://fixture.invalid'],[firstPage([]),finalCheck]);
  assert.equal(exported.code,0,exported.stderr);
  const decrypted = await runCli(['decrypt',pathname]);
  assert.deepEqual(JSON.parse(decrypted.stdout).items,[]);
});

test('invalid, partial, and looping exports never create a backup',async t => {
  const first = Array.from({length:250},(_,index) => contact(index));
  const cases = {
    corrupt:[{raw:'{"items":'}],
    partial:[firstPage(first,250),{offset:250,revision,status:503,body:{error:'unavailable'}}],
    'partial content status':[{status:206,body:{items:[contact(0)],next:null}}],
    'legacy response':[{body:{items:[],next:null}}],
    'invalid next':[firstPage(first,500)],
    'empty continuation':[firstPage(first,250),secondPage([])],
    looping:[firstPage(first,250),secondPage([first.at(-1)])],
    'consent changed between pages':[firstPage(first,250),{offset:250,revision,status:409}],
    'mixed revisions returned':[firstPage(first,250),secondPage([contact(250)],newRevision)],
    'consent changed after last page':[firstPage([contact(0)]),{...finalCheck,status:409}],
    'confirmation unavailable':[firstPage([contact(0)]),{...finalCheck,status:503}],
    'boolean flag':[firstPage([contact(0,{outage:true})])],
    'timestamp without opt-in':[firstPage([contact(0,{updates:0,updates_at:1_700_000_000_000,outage:1})])],
    'no opt-in':[firstPage([contact(0,{outage:0,outage_at:null,updates:0,updates_at:null})])]
  };
  for (const [name,pages] of Object.entries(cases)) await t.test(name,async inner => {
    const pathname = await destination(inner,name.replaceAll(' ','-')+'.backup');
    const exported = await runCli(['export',pathname,'https://fixture.invalid'],pages);
    assert.equal(exported.code,1);
    await missing(pathname);
    assert.deepEqual(await readdir(dirname(pathname)),[]);
  });
});

test('actual CLI never overwrites an existing destination',async t => {
  const pathname = await destination(t);
  await writeFile(pathname,'sentinel',{mode:0o600});
  const exported = await runCli(['export',pathname,'https://fixture.invalid'],[firstPage([]),finalCheck]);
  assert.equal(exported.code,1);
  assert.match(exported.stderr,/already exists/);
  assert.equal(await readFile(pathname,'utf8'),'sentinel');
  assert.deepEqual(await readdir(dirname(pathname)),[basename(pathname)]);
});
