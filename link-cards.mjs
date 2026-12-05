const providers = new Map([
  ['note.com', [/^\/[\w-]+\/n\/n[a-f0-9]+\/?$/, new Set(['assets.st-note.com','images.st-note.com'])]],
  ['codoc.jp', [/^\/(?:sites|posts)\/[\w/-]+$/, new Set(['codoc.jp','cdn.codoc.jp','assets.codoc.jp'])]]
]);
const imageTypes=new Set(['image/png','image/jpeg','image/webp','image/gif']);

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

export function createLinkCards({store,fetchPage=fetch,now=Date.now}) {
  store.run(`CREATE TABLE IF NOT EXISTS link_previews (
    url TEXT PRIMARY KEY,title TEXT NOT NULL,image TEXT NOT NULL,expires INTEGER NOT NULL)`);
  let nextRequest=0;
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

  async function getMetadata(origin) {
    const saved=store.get('SELECT title,image FROM link_previews WHERE url=? AND expires>?',origin.page,now());
    if (saved) return saved;
    if (now()<nextRequest) return null;
    nextRequest=now()+4500;
    let value={title:'',image:''};
    try {
      const response=await fetchPage(origin.page,{redirect:'manual',signal:AbortSignal.timeout(4000),headers:{Accept:'text/html'}});
      if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
        const body=await limited(response,240_000);
        if (body) value=articleMetadata(body.toString('utf8'),origin);
      } else await response.body?.cancel();
    } catch { /* Return a link with its domain thumbnail. */ }
    store.run(`INSERT INTO link_previews VALUES (?,?,?,?)
      ON CONFLICT(url) DO UPDATE SET title=excluded.title,image=excluded.image,expires=excluded.expires`,
    origin.page,value.title,value.image,now()+(value.image?14_400_000:480_000));
    return value;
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
    const meta=await getMetadata(origin);
    const allowed=()=>stillAuthorized() && member(room,user.id) && selected(room,mid,index)?.url===item.url;
    requireThat(meta?.image && allowed(),404,'プレビューがありません。');
    let bytes,mime;
    try {
      const response=await fetchPage(meta.image,{redirect:'manual',signal:AbortSignal.timeout(4000),headers:{Accept:'image/png,image/jpeg,image/webp,image/gif'}});
      mime=response.headers.get('content-type')?.split(';',1)[0];
      if (response.ok && imageTypes.has(mime)) bytes=await limited(response,900_000);
      else await response.body?.cancel();
    } catch { /* Leave the link available. */ }
    requireThat(bytes?.length && allowed(),404,'プレビューがありません。');
    res.writeHead(200,{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store',
      'Cross-Origin-Resource-Policy':'same-origin'}).end(bytes);
    return true;
  }
  const sweep=()=>store.run('DELETE FROM link_previews WHERE expires<=?',now());
  return {list,extension:{decorate,raw},sweep};
}
