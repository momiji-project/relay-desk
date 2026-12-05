import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const origin='https://towanote.example';
const workerSource=await readFile(new URL('../public/sw.js',import.meta.url),'utf8');

async function clickNotification(paths,{closedHome=false}={}) {
  const actions=[];
  const handlers=new Map();
  const windows=paths.map(path=>{
    const url=new URL(path,origin).href;
    return {
      url,
      async focus(){
        actions.push(['focus',url]);
        if (closedHome && path==='/') throw new Error('Client closed');
      },
      async navigate(destination){actions.push(['navigate',url,destination]);}
    };
  });
  runInNewContext(workerSource,{
    URL,
    self:{
      location:{origin},
      addEventListener(event,handler){handlers.set(event,handler);},
      clients:{
        async matchAll(){return windows;},
        async openWindow(destination){actions.push(['open',destination]);}
      }
    }
  });
  let work;
  handlers.get('notificationclick')({
    notification:{close(){actions.push(['close']);},data:{url:'https://external.example/'}},
    waitUntil(promise){work=promise;}
  });
  await work;
  return actions;
}

test('通知からチャットを開いてもBusinessやサイト管理のタブは移動しない',async ()=>{
  assert.deepEqual(await clickNotification(['/manage','/owner','/demo','/']),[
    ['close'],['focus',origin+'/']
  ]);
});

test('招待が表示中でチャットのホームがなければ別に開く',async ()=>{
  assert.deepEqual(await clickNotification(['/owner','/?invite=test-token','https://external.example/']),[
    ['close'],['open',origin+'/']
  ]);
});

test('通知を押した直後にチャットのタブが閉じた場合もホームを開く',async ()=>{
  assert.deepEqual(await clickNotification(['/owner','/'],{closedHome:true}),[
    ['close'],['focus',origin+'/'],['open',origin+'/']
  ]);
});
