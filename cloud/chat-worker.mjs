import { DurableObject } from 'cloudflare:workers';
import { ChatStore, schema } from '../chat-store.mjs';
import { createApi } from '../api.mjs';
import { createCommunity } from '../community.mjs';
import { makeMailer } from '../delivery.mjs';
import { createNotifications, notificationSchema } from '../notifications.mjs';
import { contactExport } from '../continuity.mjs';
import { makeLarkMedia } from '../lark-media.mjs';

const demoLifetime = 2 * 60 * 60 * 1000;
const minute = 60_000;

class ObjectStore extends ChatStore {
  constructor(storage) {
    super();
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(schema);
    this.sql.exec(notificationSchema);
  }
  get(sql, ...args) { return this.all(sql,...args)[0]; }
  all(sql, ...args) { return this.sql.exec(sql,...args).toArray(); }
  run(sql, ...args) { this.sql.exec(sql,...args).toArray(); }
  transaction(fn) { return this.storage.transactionSync(fn); }
}

export class RelayWorkspace extends DurableObject {
  #api;
  #community;
  #store;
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
      this.#store = store;
      const demo = mode === 'demo';
      const media = demo ? undefined : makeLarkMedia({
        store,appId:this.env.LARK_ATTACHMENT_APP_ID,appSecret:this.env.LARK_ATTACHMENT_APP_SECRET,
        baseId:this.env.LARK_ATTACHMENT_BASE_ID,tableId:this.env.LARK_ATTACHMENT_TABLE_ID,
        idField:this.env.LARK_ATTACHMENT_ID_FIELD,fileField:this.env.LARK_ATTACHMENT_FILE_FIELD
      });
      const community = createCommunity(store,{
        media,demo,baseUrl:url.origin,articleHosts:this.env.SUBSCRIPTION_HOSTS
      });
      this.#community = community;
      const contactCodeKey = this.env.CONTACT_CODE_KEY?.length>=32 ? this.env.CONTACT_CODE_KEY : undefined;
      const sendMail = demo || !contactCodeKey ? undefined : makeMailer({apiKey:this.env.RESEND_API_KEY,from:this.env.RESEND_FROM});
      const vapid = {
        subject:this.env.VAPID_SUBJECT || url.origin,
        publicKey:this.env.VAPID_PUBLIC_KEY,privateKey:this.env.VAPID_PRIVATE_KEY
      };
      const delivery = createNotifications({store,baseUrl:url.origin,vapid,sendMail,
        defer:promise=>this.ctx.waitUntil(promise)});
      if (demo) {
        store.seed();
        if (!await this.ctx.storage.getAlarm()) await this.ctx.storage.setAlarm(Date.now()+demoLifetime);
      }
      this.#api = createApi({
        store, baseUrl:url.origin, demo, poll:true,
        extensions:[community,delivery.extension,{
          revised:({room,uid})=>this.#broadcast(room,uid),
          revoked:({tokenHash})=>{
            for (const peer of this.ctx.getWebSockets()) {
              if (peer.deserializeAttachment()?.tokenHash===tokenHash) peer.close(1000,'signed out');
            }
          }
        }],sendMail,contactCodeKey,operatorBootstrapCode:demo ? undefined : this.env.OPERATOR_BOOTSTRAP_CODE,
        roomPasswordKey:demo ? undefined : this.env.ROOM_PASSWORD_KEY,
        workspaceCode:demo ? '' : this.env.WORKSPACE_ACCESS_CODE,
        smsSettings:demo ? undefined : {
          accountSid:this.env.TWILIO_ACCOUNT_SID, authToken:this.env.TWILIO_AUTH_TOKEN,
          serviceSid:this.env.TWILIO_VERIFY_SERVICE_SID, subjectKey:this.env.SMS_SUBJECT_KEY
        },
        emailSettings:demo ? undefined : {apiKey:this.env.FIREBASE_AUTH_API_KEY,pilot:this.env.PILOT_EMAIL_LOGIN},
        settings:demo ? {} : {
          google:{id:this.env.GOOGLE_CLIENT_ID,secret:this.env.GOOGLE_CLIENT_SECRET},
          line:{id:this.env.LINE_CLIENT_ID,secret:this.env.LINE_CLIENT_SECRET,allowed:this.env.LINE_LOGIN_ALLOWED==='true'}
        }
      });
    }
    if (mode !== this.#mode || url.origin !== this.#origin) return new Response(null,{status:421});
    const exported = mode==='live' && contactExport(request,this.#store,this.env.RECOVERY_EXPORT_KEY);
    if (exported) return exported;
    if (Date.now()-this.#swept > minute) {
      this.#swept = Date.now();
      this.#api.sweep();
      this.ctx.waitUntil(this.#community.sweep());
    }
    const headers = new Headers();
    const req = {
      method:request.method, body:request.body, url:url.pathname+url.search,
      headers:{...Object.fromEntries(request.headers),host:url.host},
      socket:{remoteAddress:request.headers.get('x-relay-ip') || 'unknown'}
    };
    if (url.pathname==='/api/events' && request.headers.get('upgrade')?.toLowerCase()==='websocket') {
      return this.#upgrade(req);
    }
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

  #upgrade(req) {
    const subscriber = this.#api.eventUser(req);
    if (!subscriber) return new Response(null,{status:401});
    if (this.ctx.getWebSockets(subscriber.uid).length>=5) return new Response(null,{status:429});
    const [client,server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server,[subscriber.uid]);
    server.serializeAttachment(subscriber);
    server.send('ready');
    return new Response(null,{status:101,webSocket:client});
  }

  #broadcast(room,uid) {
    const targets = new Set(room ? this.#store.all('SELECT uid FROM members WHERE room=?',room).map(member=>member.uid) : []);
    targets.add(uid);
    for (const target of targets) {
      for (const peer of this.ctx.getWebSockets(target)) {
        const info = peer.deserializeAttachment();
        if (!info || !this.#api.eventRecipient(info.tokenHash,target)) {
          peer.close(1000,'session ended');
          continue;
        }
        try { peer.send('update'); } catch { /* A disconnected device reloads on its next connection. */ }
      }
    }
  }

  webSocketMessage(peer) { peer.close(1008,'read only'); }
  webSocketClose(peer) { peer.close(); }
  webSocketError(peer) { peer.close(1011,'connection ended'); }

  async alarm() {
    for (const peer of this.ctx.getWebSockets()) peer.close(1000,'demo ended');
    await this.ctx.storage.deleteAll();
    this.#api = undefined;
    this.#community = undefined;
    this.#store = undefined;
  }
}

export default { fetch() { return new Response(null,{status:404}); } };
