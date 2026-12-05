import { DurableObject } from 'cloudflare:workers';
import { ChatStore, schema } from '../chat-store.mjs';
import { createApi } from '../api.mjs';
import { createCommunity } from '../community.mjs';
import { createBusiness } from '../business.mjs';
import { makeCloudflareMailer, makeMailer } from '../delivery.mjs';
import { createNotifications, notificationSchema } from '../notifications.mjs';
import { contactExport } from '../continuity.mjs';
import { makeLarkMedia } from '../lark-media.mjs';
import { workspaceExpired } from './workspace-lifetime.mjs';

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
  #business;
  #store;
  #mode;
  #origin;
  #swept = 0;
  #alarmArm = Promise.resolve();
  #scheduleRetryAt = 0;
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

  async #initialize(mode,origin) {
    if (this.#api) return;
    const store = new ObjectStore(this.ctx.storage);
    const savedMode = store.get("SELECT value FROM metadata WHERE key='relay_workspace_mode'")?.value;
    const savedOrigin = store.get("SELECT value FROM metadata WHERE key='relay_workspace_origin'")?.value;
    if ((savedMode && savedMode !== mode) || (savedOrigin && savedOrigin !== origin)) {
      throw new Error('Workspace mode mismatch');
    }
    store.transaction(()=>{
      store.run("INSERT OR IGNORE INTO metadata VALUES ('relay_workspace_mode',?)",mode);
      store.run("INSERT OR IGNORE INTO metadata VALUES ('relay_workspace_origin',?)",origin);
      if (mode === 'demo') store.run(`INSERT OR IGNORE INTO metadata VALUES ('relay_demo_expires',?)`,
        String(Date.now()+demoLifetime));
    });
    this.#mode = mode;
    this.#origin = origin;
    this.#store = store;
    const demo = mode === 'demo';
    const media = demo ? undefined : makeLarkMedia({
      store,appId:this.env.LARK_ATTACHMENT_APP_ID,appSecret:this.env.LARK_ATTACHMENT_APP_SECRET,
      baseId:this.env.LARK_ATTACHMENT_BASE_ID,tableId:this.env.LARK_ATTACHMENT_TABLE_ID,
      idField:this.env.LARK_ATTACHMENT_ID_FIELD,fileField:this.env.LARK_ATTACHMENT_FILE_FIELD
    });
    const community = createCommunity(store,{
      media,demo,baseUrl:origin,articleHosts:this.env.SUBSCRIPTION_HOSTS
    });
    const business = createBusiness({store,media,demo});
    this.#business = business;
    this.#community = community;
    const contactCodeKey = this.env.CONTACT_CODE_KEY?.length>=32 ? this.env.CONTACT_CODE_KEY : undefined;
    const sendMail = demo || !contactCodeKey ? undefined : makeCloudflareMailer(this.env.TOWANOTE_EMAIL) ||
      makeMailer({apiKey:this.env.RESEND_API_KEY,from:this.env.RESEND_FROM});
    const vapid = {
      subject:this.env.VAPID_SUBJECT || origin,
      publicKey:this.env.VAPID_PUBLIC_KEY,privateKey:this.env.VAPID_PRIVATE_KEY
    };
    const delivery = createNotifications({store,baseUrl:origin,vapid,sendMail,
      defer:promise=>this.ctx.waitUntil(promise)});
    this.#api = createApi({
      store, baseUrl:origin, demo, poll:true, business,conversationAttachments:community.operatorAttachments,
      operatorArticles:community.operatorArticles,
      siteOwnerEmail:demo ? '' : this.env.SITE_OWNER_EMAIL,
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
      emailSettings:demo ? undefined : {
        apiKey:this.env.FIREBASE_AUTH_API_KEY,pilot:this.env.PILOT_EMAIL_LOGIN,codeKey:this.env.EMAIL_AUTH_ID_KEY
      },
      settings:demo ? {} : {
        google:{id:this.env.GOOGLE_CLIENT_ID,secret:this.env.GOOGLE_CLIENT_SECRET},
        line:{id:this.env.LINE_CLIENT_ID,secret:this.env.LINE_CLIENT_SECRET,allowed:this.env.LINE_LOGIN_ALLOWED==='true'}
      }
    });
    business.setScheduler(()=>this.#armAlarmWithRetry());
    try { await this.#armAlarmWithRetry(); }
    catch (error) { console.error('予約配信アラームの復旧に失敗しました',error?.name || 'Error'); }
  }

  async #armAlarmWithRetry(notBefore=0) {
    let failure;
    for (const delay of [0,100,500,2_000]) {
      if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
      try {
        await this.#armAlarm(notBefore);
        this.#store?.run("DELETE FROM metadata WHERE key='relay_alarm_pending'");
        return;
      } catch (error) {
        failure = error;
        try {
          this.#store?.run(`INSERT INTO metadata(key,value) VALUES ('relay_alarm_pending',?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value`,String(Date.now()));
        } catch { /* The original alarm storage failure remains authoritative. */ }
      }
    }
    throw failure;
  }

  #armAlarm(notBefore=0) {
    this.#scheduleRetryAt = Math.max(this.#scheduleRetryAt,notBefore);
    const update = async()=>{
      // Recompute after all earlier alarm mutations finish. This prevents an awaited stale
      // schedule/cancel operation from overwriting a newer, earlier alarm.
      if (!this.#store || !this.#business) return;
      const times = [];
      if (this.#mode === 'demo') {
        const expires = Number(this.#store.get("SELECT value FROM metadata WHERE key='relay_demo_expires'")?.value);
        if (Number.isFinite(expires)) times.push(expires);
      }
      const scheduled = this.#business.nextScheduledAt();
      if (scheduled !== null) times.push(scheduled);
      if (!times.length) {
        if (await this.ctx.storage.getAlarm()) await this.ctx.storage.deleteAlarm();
        return;
      }
      const next = Math.max(Date.now(),this.#scheduleRetryAt,Math.min(...times));
      const current = await this.ctx.storage.getAlarm();
      if (current === null || Math.abs(current-next)>500) await this.ctx.storage.setAlarm(next);
    };
    const pending = this.#alarmArm.then(update,update);
    this.#alarmArm = pending.catch(()=>{});
    return pending;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const mode = request.headers.get('x-relay-mode');
    if (mode === 'gate' && url.pathname === '/internal/demo') return this.admit(request);
    if (mode !== 'demo' && mode !== 'live') return new Response(null,{status:404});
    if (this.env.BASE_URL && url.origin !== this.env.BASE_URL) return new Response(null,{status:421});
    if (!this.#api) {
      try { await this.#initialize(mode,url.origin); }
      catch { return new Response(null,{status:421}); }
    }
    if (mode !== this.#mode || url.origin !== this.#origin) return new Response(null,{status:421});
    if (this.#store.get("SELECT 1 FROM metadata WHERE key='relay_alarm_pending'")) {
      this.ctx.waitUntil(this.#armAlarmWithRetry().catch(error=>
        console.error('予約配信アラームの再設定に失敗しました',error?.name || 'Error')));
    }
    const exported = mode==='live' && contactExport(request,this.#store,this.env.RECOVERY_EXPORT_KEY);
    if (exported) return exported;
    if (Date.now()-this.#swept > minute) {
      this.#swept = Date.now();
      this.#api.sweep();
      this.ctx.waitUntil(this.#community.sweep());
      this.ctx.waitUntil(this.#business.sweep());
      this.ctx.waitUntil(this.#business.runDue().then(()=>{
        this.#scheduleRetryAt = 0;
        return this.#armAlarmWithRetry();
      }).catch(error=>{
        console.error('予約配信の実行に失敗しました',error?.name || 'Error');
        return this.#armAlarmWithRetry(Date.now()+minute);
      }));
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
    if (/^\/api\/manage\/accounts\/[\w-]+\/campaigns\/[\w-]+\/(schedule|cancel)$/.test(url.pathname)) {
      // Re-arm after the response path as well. The reservation remains durable even if the
      // first setAlarm call transiently fails inside the route callback.
      this.ctx.waitUntil(this.#armAlarmWithRetry().catch(error=>{
        console.error('予約配信アラームの設定に失敗しました',error?.name || 'Error');
        return this.#armAlarmWithRetry(Date.now()+minute);
      }));
    }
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
    let store = this.#store;
    if (!store) store = new ObjectStore(this.ctx.storage);
    const mode = store.get("SELECT value FROM metadata WHERE key='relay_workspace_mode'")?.value;
    const origin = store.get("SELECT value FROM metadata WHERE key='relay_workspace_origin'")?.value || this.env.BASE_URL;
    if (mode !== 'demo' && mode !== 'live') {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const expires = Number(store.get("SELECT value FROM metadata WHERE key='relay_demo_expires'")?.value);
    if (workspaceExpired(mode,expires)) {
      for (const peer of this.ctx.getWebSockets()) peer.close(1000,'demo ended');
      await this.ctx.storage.deleteAll();
      this.#api = undefined;
      this.#community = undefined;
      this.#business = undefined;
      this.#store = undefined;
      this.#mode = undefined;
      this.#origin = undefined;
      this.#scheduleRetryAt = 0;
      return;
    }
    if (!origin) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.#initialize(mode,origin);
    let retryAt = 0;
    try {
      await this.#business.runDue();
      this.#scheduleRetryAt = 0;
    }
    catch (error) {
      retryAt = Date.now()+minute;
      console.error('予約配信アラームの実行に失敗しました',error?.name || 'Error');
    }
    await this.#business.sweep();
    this.#api.sweep();
    await this.#armAlarmWithRetry(retryAt);
  }
}

export default { fetch() { return new Response(null,{status:404}); } };
