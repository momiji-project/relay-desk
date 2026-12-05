import { createHash, timingSafeEqual } from 'node:crypto';

const contactPath = '/api/ops/contact-export';
const contactRevisionKey = 'contact_export_revision';
const revisionPattern = /^[0-9a-f]{32}$/;
const pageSize = 250;
const maxContacts = 20_000;
const digest = value => createHash('sha256').update(value).digest();

const privateHeaders = {
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff'
};

function emptyResponse(status) {
  return new Response(null,{status,headers:privateHeaders});
}

function exportQuery(searchParams) {
  const values = Object.create(null);
  const allowed = new Set(['format','offset','revision','check']);
  for (const [name,value] of searchParams) {
    if (!allowed.has(name) || Object.hasOwn(values,name)) return null;
    values[name] = value;
  }
  const names = Object.keys(values);
  if (values.format !== '2') return null;
  if (names.length === 1) return {kind:'page',offset:0,revision:null};
  if (names.length === 3 && values.check === '1' && revisionPattern.test(values.revision || '')) {
    return {kind:'check',revision:values.revision};
  }
  if (names.length !== 3 || !Object.hasOwn(values,'offset') || Object.hasOwn(values,'check') ||
      !revisionPattern.test(values.revision || '') || !/^[1-9][0-9]*$/.test(values.offset)) return null;
  const offset = Number(values.offset);
  if (!Number.isSafeInteger(offset) || offset % pageSize !== 0 ||
      offset < pageSize || offset >= maxContacts) return null;
  return {kind:'page',offset,revision:values.revision};
}

function currentRevision(store) {
  return store.get('SELECT value FROM metadata WHERE key=?',contactRevisionKey)?.value;
}

export function contactExport(request,store,key) {
  const url = new URL(request.url);
  if (url.pathname !== contactPath) return null;
  const credential = request.headers.get('authorization') || '';
  if (request.method !== 'GET' || typeof key !== 'string' || key.length < 32 ||
      !timingSafeEqual(digest(credential),digest('Bearer '+key))) {
    return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  }
  const query = exportQuery(url.searchParams);
  if (!query) return emptyResponse(400);
  if (query.kind === 'check') {
    const unchanged = store.transaction(() => currentRevision(store) === query.revision);
    return emptyResponse(unchanged ? 204 : 409);
  }
  const page = store.transaction(() => {
    const revision = currentRevision(store);
    if (!revisionPattern.test(revision || '') || (query.revision && query.revision !== revision)) {
      return {stale:true};
    }
    const rows = store.all(`SELECT lower(email) AS email,max(outage) AS outage,max(updates) AS updates,
      max(verified_at) AS verified_at,max(outage_at) AS outage_at,max(updates_at) AS updates_at,
      max(updated) AS updated
      FROM user_contacts WHERE verified_at IS NOT NULL AND (outage=1 OR updates=1)
      GROUP BY lower(email) ORDER BY lower(email) LIMIT ? OFFSET ?`,pageSize+1,query.offset);
    return {revision,rows};
  });
  if (page.stale) return emptyResponse(409);
  if (query.offset === maxContacts-pageSize && page.rows.length > pageSize) return emptyResponse(413);
  const items = page.rows.slice(0,pageSize);
  return Response.json({
    items,
    revision:page.revision,
    next:page.rows.length > pageSize ? query.offset+pageSize : null
  },{headers:privateHeaders});
}
