import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { Store } from './store.mjs';
import { createApi } from './api.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const files = new Map([
  ['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/ui.js',['ui.js','text/javascript']], ['/style.css',['style.css','text/css']]
].map(([route,[file,mime]]) => [route, [readFileSync(resolve(root,'public',file)), mime]]));

export function createApp({dbFile,baseUrl,demo=false,...options}) {
  const store = new Store(dbFile,demo?'demo':'live');
  const api = createApi({store,baseUrl,demo,...options});
  const base = new URL(baseUrl);
  const housekeeping = setInterval(api.sweep,20_000);
  housekeeping.unref();
  const server = createServer({requestTimeout:30000,headersTimeout:12000},(req,res) => {
    if (req.headers.host === base.host && (req.method === 'GET' || req.method === 'HEAD') && files.has(req.url.split('?')[0])) {
      const [body,mime] = files.get(req.url.split('?')[0]);
      res.writeHead(200,{
        'Content-Type':mime+'; charset=utf-8', 'Cache-Control':'no-store',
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
    line: {id:process.env.LINE_CLIENT_ID,secret:process.env.LINE_CLIENT_SECRET}
  };
  createApp({dbFile:resolve(data,'relay.sqlite'),baseUrl,demo,workspaceCode:process.env.WORKSPACE_ACCESS_CODE?.trim(),settings})
    .listen(port,host,() => console.log('Relay Desk  ' + baseUrl));
}
