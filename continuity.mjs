import { createHash, timingSafeEqual } from 'node:crypto';

const contactPath = '/api/ops/contact-export';
const digest = value => createHash('sha256').update(value).digest();

export function contactExport(request,store,key) {
  const url = new URL(request.url);
  if (url.pathname !== contactPath) return null;
  const credential = request.headers.get('authorization') || '';
  if (request.method !== 'GET' || typeof key !== 'string' || key.length < 32 ||
      !timingSafeEqual(digest(credential),digest('Bearer '+key))) {
    return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  }
  const after = url.searchParams.get('after') || '';
  if (after.length > 254) return new Response(null,{status:400,headers:{'Cache-Control':'no-store'}});
  const rows = store.all(`SELECT lower(email) AS email,max(outage) AS outage,max(updates) AS updates,
    max(verified_at) AS verified_at,max(outage_at) AS outage_at,max(updates_at) AS updates_at,
    max(updated) AS updated
    FROM user_contacts WHERE verified_at IS NOT NULL AND (outage=1 OR updates=1) AND lower(email)>?
    GROUP BY lower(email) ORDER BY lower(email) LIMIT 251`,after);
  const items = rows.slice(0,250);
  return Response.json({items,next:rows.length>250 ? items.at(-1).email : null},
    {headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}
