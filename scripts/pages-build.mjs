import { cp, mkdir, rm, writeFile } from 'node:fs/promises';

const output = new URL('../.pages-build/',import.meta.url);
await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});
await cp(new URL('../public/',import.meta.url),output,{recursive:true});
await cp(new URL('../cloud/pages-worker.mjs',import.meta.url),new URL('_worker.js',output));
await writeFile(new URL('_routes.json',output),JSON.stringify({
  version:1, include:['/','/manage','/manage/','/api/*','/auth/*','/demo','/demo/*'],exclude:[]
}));
await writeFile(new URL('_headers',output),`/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:
/sw.js
  Cache-Control: no-cache
  Service-Worker-Allowed: /
`);
