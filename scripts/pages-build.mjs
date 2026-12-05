import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const output = new URL('../.pages-build/',import.meta.url);
await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});
await cp(new URL('../public/',import.meta.url),output,{recursive:true});
for (const name of ['manage','owner']) {
  const html=new URL(name+'.html',output);
  let source=await readFile(html,'utf8');
  for (const extension of ['js','css']) {
    const asset=name+'.'+extension;
    const content=await readFile(new URL(asset,output));
    const version=createHash('sha256').update(content).digest('hex').slice(0,12);
    source=source.replace('"/'+asset+'"','"/'+asset+'?v='+version+'"');
  }
  await writeFile(html,source);
}
await cp(new URL('../cloud/pages-worker.mjs',import.meta.url),new URL('_worker.js',output));
await writeFile(new URL('_routes.json',output),JSON.stringify({
  version:1, include:['/','/manage','/manage/','/owner','/owner/','/api/*','/auth/*','/demo','/demo/*'],exclude:[]
}));
await writeFile(new URL('_headers',output),`/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data: blob:; media-src 'self' blob:
/sw.js
  Cache-Control: no-cache
  Service-Worker-Allowed: /
/icons/stickers-v2/*
  Cache-Control: public, max-age=31536000, immutable
/icons/stickers-v3/*
  Cache-Control: public, max-age=31536000, immutable
/icons/stickers-v4/*
  Cache-Control: public, max-age=31536000, immutable
/icons/stickers-v5/*
  Cache-Control: public, max-age=31536000, immutable
`);
