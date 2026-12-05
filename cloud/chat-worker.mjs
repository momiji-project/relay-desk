import { DurableObject } from 'cloudflare:workers';
import { ChatStore, schema } from '../chat-store.mjs';
import { createApi } from '../api.mjs';

const demoLifetime = 2 * 60 * 60 * 1000;
const minute = 60_000;

class ObjectStore extends ChatStore {
  constructor(storage) {
    super();
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(schema);
  }
  get(sql, ...args) { return this.all(sql,...args)[0]; }
  all(sql, ...args) { return this.sql.exec(sql,...args).toArray(); }
  run(sql, ...args) { this.sql.exec(sql,...args).toArray(); }
  transaction(fn) { return this.storage.transactionSync(fn); }
}

export class RelayWorkspace extends DurableObject {
  #api;
  #mode;
  #origin;
  #swept = 0;
  #visitors = new Map();
  #total = 0;
  #gateReset = 0;

  admit(request) {
    const now = Date.now();
    if (now >= this.#gateReset) {
      this.#visitors.clear();
      this.#total = 0;
      this.#gateReset = now + minute;
    }
    const ip = request.headers.get('x-relay-ip') || 'unknown';
    const count = (this.#visitors.get(ip) || 0) + 1;
    if (count > 4 || this.#total >= 50) return new Response(null,{status:429,headers:{'Retry-After':'60'}});
    this.#visitors.set(ip,count);
    this.#total++;
    return new Response(null,{status:204});
  }

  async fetch(request) {
    const url = new URL(request.url);
    const mode = request.headers.get('x-relay-mode');
    if (mode === 'gate' && url.pathname === '/internal/demo') return this.admit(request);
    if (mode !== 'demo' && mode !== 'live') return new Response(null,{status:404});
    if (this.env.BASE_URL && url.origin !== this.env.BASE_URL) return new Response(null,{status:421});
    if (!this.#api) {
      this.#mode = mode;
      this.#origin = url.origin;
      const store = new ObjectStore(this.ctx.storage);
      const demo = mode === 'demo';
      if (demo) {
        store.seed();
        if (!await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(Date.now()+demoLifetime);
      }
      this.#api = createApi({
        store, baseUrl:url.origin, demo, poll:true,
        workspaceCode:demo ? '' : this.env.WORKSPACE_ACCESS_CODE,
        settings:demo ? {} : {
          google:{id:this.env.GOOGLE_CLIENT_ID,secret:this.env.GOOGLE_CLIENT_SECRET},
          line:{id:this.env.LINE_CLIENT_ID,secret:this.env.LINE_CLIENT_SECRET}
        }
      });
    }
    if (mode !== this.#mode || url.origin !== this.#origin) return new Response(null,{status:421});
    if (Date.now()-this.#swept > minute) {
      this.#swept = Date.now();
      this.#api.sweep();
    }
    const headers = new Headers();
    const req = {
      method:request.method, body:request.body, url:url.pathname+url.search,
      headers:{...Object.fromEntries(request.headers),host:url.host},
      socket:{remoteAddress:request.headers.get('x-relay-ip') || 'unknown'}
    };
    let response;
    const res = {
      headersSent:false,
      appendHeader(name,value) { headers.append(name,value); },
      setHeader(name,value) { headers.set(name,value); },
      writeHead(status, values={}) {
        for (const [name,value] of Object.entries(values)) headers.set(name,value);
        this.headersSent = true;
        return {end(body) { response = new Response(body,{status,headers}); }};
      }
    };
    await this.#api.handle(req,res);
    return response || new Response(null,{status:500});
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
    this.#api = undefined;
  }
}

export default { fetch() { return new Response(null,{status:404}); } };
