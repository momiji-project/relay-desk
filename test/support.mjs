import { once } from 'node:events';
import { createServer } from 'node:net';
import { createApp } from '../server.mjs';

export async function fixture(options={}) {
  const provisional = createServer().listen(0,'127.0.0.1');
  await once(provisional,'listening');
  const port = provisional.address().port;
  await new Promise(resolve => provisional.close(resolve));
  const url = 'http://127.0.0.1:'+port;
  const server = createApp({baseUrl:url,dbFile:':memory:',demo:true,...options});
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return {url,stop() {
    return new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }};
}
