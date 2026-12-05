const providers = new Map([
  ['note.com', [/^\/[\w-]+\/n\/n[a-f0-9]+\/?$/, new Set(['assets.st-note.com','images.st-note.com'])]],
  ['codoc.jp', [/^\/(?:sites|posts)\/[\w/-]+$/, new Set(['codoc.jp','cdn.codoc.jp','assets.codoc.jp'])]]
]);
const imageTypes=new Set(['image/png','image/jpeg','image/webp','image/gif']);
const queueLimit=8;
const authorizationLimit=64;
const imageLifetime=60_000;

function link(value) {
  if (!value || value.length>2048) return null;
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function previewOrigin(value) {
  const url=link(value);
  const provider=url && providers.get(url.hostname);
  return provider && url.protocol==='https:' && !url.port && provider[0].test(url.pathname) ?
    {page:new URL(url.pathname,url.origin).href,hosts:provider[1]} : null;
}

function attributes(tag) {
  const values=new Map();
  for (const [,key,double,single] of tag.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    values.set(key.toLowerCase(),(double ?? single).replaceAll('&amp;','&').replaceAll('&quot;','"'));
  }
  return values;
}

export function articleMetadata(markup,origin) {
  let title='',image='';
  for (const [tag] of markup.matchAll(/<meta\b[^>]{1,3000}>/gi)) {
    const attrs=attributes(tag);
    const name=attrs.get('property') || attrs.get('name');
    const value=attrs.get('content')?.trim();
    if (name==='og:title' && value && !title) title=value.slice(0,120);
    if (['og:image','twitter:image'].includes(name) && value && !image) {
      try {
        const candidate=link(new URL(value,origin.page).href);
        if (candidate?.protocol==='https:' && !candidate.port && origin.hosts.has(candidate.hostname)) image=candidate.href;
      } catch { /* Ignore malformed preview metadata. */ }
    }
    if (title && image) break;
  }
  return {title,image};
}

async function limited(response,max) {
  if (!response.body || Number(response.headers.get('content-length'))>max) {
    await response.body?.cancel();
    return null;
  }
  const reader=response.body.getReader();
  const chunks=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return Buffer.concat(chunks,size);
      size+=value.length;
      if (size>max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
}

async function documentHead(response,max) {
  if (!response.body) return null;
  const reader=response.body.getReader();
  const content=Buffer.allocUnsafe(max);
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return content.subarray(0,size);
      const available=max-size;
      if (available<=0) { await reader.cancel(); return null; }
      const length=Math.min(value.length,available);
      Buffer.from(value.buffer,value.byteOffset,length).copy(content,size);
      const searchStart=Math.max(0,size-16);
      size+=length;
      const text=content.toString('ascii',searchStart,size);
      const match=/<\/head\s*>/i.exec(text);
      if (match) {
        await reader.cancel();
        return content.subarray(0,searchStart+match.index+match[0].length);
      }
      if (value.length>available || size===max) { await reader.cancel(); return null; }
    }
  } finally {reader.releaseLock();}
}

export function postedLinks(row,card) {
  const urls=new Map();
  for (const [token] of row.body.matchAll(/https?:\/\/[^\s<>"'、。！？（）「」『』]+/gi)) {
    const url=link(token.replace(/[.,!?;:\])]+$/,''));
    if (url) urls.set(url.href,{url:url.href,title:url.hostname});
    if (urls.size===10) break;
  }
  const official=link(card?.url);
  if (official) urls.set(official.href,{url:official.href,title:card.label || official.hostname,image:card.image || undefined});
  return [...urls.values()].map((item,index)=>({...item,index,mid:row.id,at:row.at,preview:!item.image && !!previewOrigin(item.url)}));
}

export function createLinkCards({
  store,fetchPage=fetch,now=Date.now,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  requestInterval=4500,batchLimit=25,batchCooldown=15 * 60 * 1000
}) {
  store.run(`CREATE TABLE IF NOT EXISTS link_previews (
    url TEXT PRIMARY KEY,title TEXT NOT NULL,image TEXT NOT NULL,expires INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS link_preview_transport (
    id INTEGER PRIMARY KEY CHECK (id=1),next INTEGER NOT NULL,count INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS link_preview_stops (
    provider TEXT PRIMARY KEY,status INTEGER NOT NULL,stopped INTEGER NOT NULL)`);
  const pending=new Map();
  const imageCache=new Map();
  let tail=Promise.resolve();
  let ticketCount=0;
  const hasCampaigns=()=>!!store.get("SELECT 1 FROM sqlite_master WHERE name='business_campaign_messages' AND type='table'");
  const member=(room,uid)=>!!store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,uid);
  function parse(card) { return card ? JSON.parse(card) : null; }
  function list(room,before=Number.MAX_SAFE_INTEGER) {
    const campaigns=hasCampaigns();
    const rows=store.all(`SELECT m.id,m.body,m.at${campaigns?',c.card':''} FROM messages m
      ${campaigns?'LEFT JOIN business_campaign_messages b ON b.mid=m.id LEFT JOIN business_campaigns c ON c.id=b.campaign':''}
      WHERE m.room=? AND m.deleted IS NULL AND m.id<? AND (instr(lower(m.body),'http')>0
      ${campaigns?"OR json_extract(c.card,'$.url')<>''":''}) ORDER BY m.id DESC LIMIT 31`,room,before);
    const page=rows.slice(0,30);
    const items=page.flatMap(row=>postedLinks(row,parse(row.card))).map(item=>{
      const origin=item.preview && previewOrigin(item.url);
      const cached=origin && store.get('SELECT title FROM link_previews WHERE url=? AND expires>?',origin.page,now());
      return cached?.title ? {...item,title:cached.title} : item;
    });
    return {items,next:rows.length>30?page.at(-1).id:null};
  }

  function decorate({result}) {
    for (const row of result?.rows || []) {
      if (row.deleted || row.business?.card?.url || row.business?.card?.image || row.attachments?.length) continue;
      const url=/^https?:\/\/[^\s]+$/i.test(row.body.trim()) && link(row.body.trim());
      if (url) row.linkCard=postedLinks(row).find(item=>item.url===url.href);
    }
    return result;
  }

  const stopped=provider=>!!store.get('SELECT 1 FROM link_preview_stops WHERE provider=?',provider);

  async function pacedFetch(origin,target,{headers},allowed) {
    const provider=new URL(origin.page).hostname;
    if (stopped(provider)) return null;
    const current=now();
    let state=store.get('SELECT next,count FROM link_preview_transport WHERE id=1');
    if (!state) state={next:current,count:0};
    if (state.count>=batchLimit) {
      if (current<state.next) return null;
      state={next:current,count:0};
    }
    const start=Math.max(current,state.next);
    if (start-current>requestInterval) return null;
    if (start>current) await wait(start-current);
    if (!allowed() || stopped(provider)) return null;
    const started=now();
    const count=state.count+1;
    const next=count>=batchLimit ? started+batchCooldown : started+requestInterval;
    store.run(`INSERT INTO link_preview_transport VALUES (1,?,?)
      ON CONFLICT(id) DO UPDATE SET next=excluded.next,count=excluded.count`,next,count);
    const response=await fetchPage(target,{redirect:'manual',signal:AbortSignal.timeout(4000),headers});
    if ([401,403,429].includes(response.status)) {
      store.run(`INSERT INTO link_preview_stops VALUES (?,?,?)
        ON CONFLICT(provider) DO UPDATE SET status=excluded.status,stopped=excluded.stopped`,
      provider,response.status,now());
      try { await response.body?.cancel(); } catch { /* The durable stop is already recorded. */ }
      return null;
    }
    return response;
  }

  async function getMetadata(origin,allowed) {
    const saved=store.get('SELECT title,image FROM link_previews WHERE url=? AND expires>?',origin.page,now());
    if (saved) return saved;
    let value={title:'',image:''};
    let temporaryFailure=false;
    try {
      if (!allowed()) return null;
      const response=await pacedFetch(origin,origin.page,{headers:{Accept:'text/html'}},allowed);
      if (!response) return null;
      if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
        const body=await documentHead(response,240_000);
        if (body) value=articleMetadata(body.toString('utf8'),origin);
      } else await response.body?.cancel();
      temporaryFailure=response.status>=500;
    } catch { temporaryFailure=true; }
    store.run(`INSERT INTO link_previews VALUES (?,?,?,?)
      ON CONFLICT(url) DO UPDATE SET title=excluded.title,image=excluded.image,expires=excluded.expires`,
    origin.page,value.title,value.image,now()+(value.image?14_400_000:temporaryFailure?60_000:480_000));
    return value;
  }

  function cachedImage(url) {
    const value=imageCache.get(url);
    if (value?.expires>now()) return value;
    if (value) imageCache.delete(url);
    return null;
  }

  function schedule(key,allowed,run) {
    const current=pending.get(key);
    if (current) {
      if (!current.authorizations.has(allowed) && current.authorizations.size>=authorizationLimit) {
        return Promise.resolve(null);
      }
      current.authorizations.add(allowed);
      return current.promise;
    }
    if (ticketCount>=queueLimit) return Promise.resolve(null);
    const entry={authorizations:new Set([allowed])};
    const ahead=tail;
    let release;
    tail=new Promise(resolve=>{release=resolve;});
    ticketCount++;
    entry.promise=(async()=>{
      await ahead;
      const authorized=()=>[...entry.authorizations].some(check=>check());
      return authorized() ? run(authorized) : null;
    })().catch(()=>null).finally(()=>{
      pending.delete(key);
      ticketCount--;
      release();
    });
    pending.set(key,entry);
    return entry.promise;
  }

  function preview(origin,allowed) {
    return schedule(origin.page,allowed,async authorized=>{
      const meta=await getMetadata(origin,authorized);
      if (!meta?.image || !authorized()) return null;
      const saved=cachedImage(meta.image);
      if (saved) return saved;
      let bytes,mime;
      try {
        const response=await pacedFetch(origin,meta.image,{headers:{Accept:'image/png,image/jpeg,image/webp,image/gif'}},authorized);
        if (!response) return null;
        mime=response.headers.get('content-type')?.split(';',1)[0];
        if (response.ok && imageTypes.has(mime)) bytes=await limited(response,900_000);
        else await response.body?.cancel();
      } catch { return null; }
      if (!bytes?.length || !authorized()) return null;
      const value={bytes,mime,expires:now()+imageLifetime};
      if (imageCache.size>=queueLimit) imageCache.delete(imageCache.keys().next().value);
      imageCache.set(meta.image,value);
      return value;
    });
  }

  function selected(room,mid,index) {
    const row=store.get('SELECT id,at,body FROM messages WHERE id=? AND room=? AND deleted IS NULL',mid,room);
    if (!row) return null;
    const campaign=hasCampaigns() && store.get(`SELECT c.card FROM business_campaign_messages b
      JOIN business_campaigns c ON c.id=b.campaign WHERE b.mid=? AND c.status='sent'`,mid);
    return postedLinks(row,parse(campaign?.card))[index];
  }

  async function raw({path,url,method,user,res,requireThat,stillAuthorized}) {
    const match=path.match(/^\/api\/rooms\/([\w-]{1,64})\/link-thumbnail\/(\d{1,15})$/);
    if (!match) return false;
    const [,room,supplied]=match;
    const mid=Number(supplied);
    const index=Number(url.searchParams.get('index') || 0);
    requireThat(method==='GET' && Number.isInteger(index) && index>=0 && index<=10 && member(room,user.id),404,'プレビューがありません。');
    const item=selected(room,mid,index);
    const origin=item?.preview && previewOrigin(item.url);
    requireThat(origin,404,'プレビューがありません。');
    const allowed=()=>{
      if (!stillAuthorized() || !member(room,user.id)) return false;
      const current=selected(room,mid,index);
      return !!current?.preview && current.url===item.url;
    };
    const image=await preview(origin,allowed);
    requireThat(image?.bytes?.length && allowed(),404,'プレビューがありません。');
    res.writeHead(200,{'Content-Type':image.mime,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store',
      'Cross-Origin-Resource-Policy':'same-origin'}).end(image.bytes);
    return true;
  }
  const sweep=()=>{
    store.run('DELETE FROM link_previews WHERE expires<=?',now());
    for (const [url,image] of imageCache) if (image.expires<=now()) imageCache.delete(url);
  };
  return {list,extension:{decorate,raw},sweep};
}
