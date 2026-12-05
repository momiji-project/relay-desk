import { createServer } from 'node:http';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { Store } from './store.mjs';
import { createApi } from './api.mjs';
import { createCommunity } from './community.mjs';
import { makeMailer } from './delivery.mjs';
import { createNotifications, notificationSchema } from './notifications.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const files = new Map([
  ['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/ui.js',['ui.js','text/javascript']], ['/style.css',['style.css','text/css']],
  ['/manifest.webmanifest',['manifest.webmanifest','application/manifest+json']],
  ['/sw.js',['sw.js','text/javascript']],
  ['/manage',['manage.html','text/html']], ['/manage/',['manage.html','text/html']],
  ['/manage.js',['manage.js','text/javascript']], ['/manage.css',['manage.css','text/css']],
  ['/privacy',['privacy.html','text/html']], ['/terms',['terms.html','text/html']],
  ['/policy.css',['policy.css','text/css']],
  ['/demo-article',['demo-article.html','text/html']],
  ['/favicon.ico',['favicon.ico','image/x-icon']],
  ['/icons/apple-touch-icon.png',['icons/apple-touch-icon.png','image/png']],
  ['/icons/icon-maskable-512.png',['icons/icon-maskable-512.png','image/png']],
  ['/icons/icon-192.png',['icons/icon-192.png','image/png']],
  ['/icons/icon-512.png',['icons/icon-512.png','image/png']]
]);

function mediaFor(file) {
  if (file === ':memory:') {
    const objects = new Map();
    return {put:(id,body)=>objects.set(id,body),get:id=>objects.get(id),delete:id=>objects.delete(id)};
  }
  const directory = resolve(dirname(file),'attachments');
  mkdirSync(directory,{recursive:true,mode:0o700});
  return {
    put:(id,body) => writeFile(resolve(directory,id),body,{mode:0o600,flag:'wx'}),
    async get(id) {
      try { return await readFile(resolve(directory,id)); }
      catch (error) { if (error.code!=='ENOENT') throw error; }
    },
    delete:id => rm(resolve(directory,id),{force:true})
  };
}

export function createApp({dbFile,baseUrl,demo=false,media,extensions=[],sendMail,vapid,articleHosts,...options}) {
  const store = new Store(dbFile,demo?'demo':'live');
  store.db.exec(notificationSchema);
  const community = createCommunity(store,{media:media===false ? null : media || mediaFor(dbFile),demo,baseUrl,articleHosts});
  const delivery = createNotifications({store,baseUrl,sendMail,vapid});
  const api = createApi({store,baseUrl,demo,sendMail,extensions:[community,delivery.extension,...extensions],...options});
  const base = new URL(baseUrl);
  const housekeeping = setInterval(() => {
    api.sweep();
    void community.sweep();
  },20_000);
  housekeeping.unref();
  const server = createServer({requestTimeout:30000,headersTimeout:12000},(req,res) => {
    if (req.headers.host === base.host && (req.method === 'GET' || req.method === 'HEAD') && files.has(req.url.split('?')[0])) {
      const [asset,mime] = files.get(req.url.split('?')[0]);
      const filename = resolve(root,'public',asset);
      if (!lstatSync(filename,{throwIfNoEntry:false})?.isFile()) {
        res.writeHead(404).end();
        return;
      }
      const body = readFileSync(filename);
      res.writeHead(200,{
        'Content-Type':mime+(mime.startsWith('image/')?'':'; charset=utf-8'), 'Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:"
      }).end(req.method==='HEAD' ? undefined : body);
      return;
    }
    void api.handle(req,res);
  });
  server.on('close',() => {
    clearInterval(housekeeping);
    store.db.close();
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.env.RELAY_DEMO === '1';
  const port = Number(process.env.PORT || 4318);
  const host = process.env.HOST || '127.0.0.1';
  const baseUrl = process.env.BASE_URL || 'http://localhost:' + port;
  if (demo && !['127.0.0.1','::1'].includes(host)) throw new Error('Demo must bind to a loopback interface');
  const data = resolve(process.env.DATA_DIR || (demo ? './data/demo' : './data/live'));
  mkdirSync(data,{recursive:true,mode:0o700});
  const settings = {
    google: {id:process.env.GOOGLE_CLIENT_ID,secret:process.env.GOOGLE_CLIENT_SECRET},
    line: {id:process.env.LINE_CLIENT_ID,secret:process.env.LINE_CLIENT_SECRET,allowed:process.env.LINE_LOGIN_ALLOWED==='true'}
  };
  const sendMail = !demo && makeMailer({apiKey:process.env.RESEND_API_KEY,from:process.env.RESEND_FROM});
  createApp({dbFile:resolve(data,'relay.sqlite'),baseUrl,demo,workspaceCode:process.env.WORKSPACE_ACCESS_CODE?.trim(),
    operatorBootstrapCode:process.env.OPERATOR_BOOTSTRAP_CODE,
    roomPasswordKey:process.env.ROOM_PASSWORD_KEY,
    smsSettings:{accountSid:process.env.TWILIO_ACCOUNT_SID,authToken:process.env.TWILIO_AUTH_TOKEN,
      serviceSid:process.env.TWILIO_VERIFY_SERVICE_SID,subjectKey:process.env.SMS_SUBJECT_KEY},
    emailSettings:{apiKey:process.env.FIREBASE_AUTH_API_KEY,pilot:process.env.PILOT_EMAIL_LOGIN},
    settings,sendMail:sendMail || undefined,contactCodeKey:process.env.CONTACT_CODE_KEY,articleHosts:process.env.SUBSCRIPTION_HOSTS,
    vapid:{subject:process.env.VAPID_SUBJECT,publicKey:process.env.VAPID_PUBLIC_KEY,privateKey:process.env.VAPID_PRIVATE_KEY}})
    .listen(port,host,() => console.log('TowaNote  ' + baseUrl));
}
