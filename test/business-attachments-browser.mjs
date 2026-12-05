import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const local=await fixture();
const browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const roomName='Business添付UI検証';
const originals=[];
const originalPath=/\/api\/(?:manage\/accounts\/[^/]+\/conversations\/[^/]+\/)?attachments\/[0-9a-f-]{36}$/;

function trackOriginals(context){
  context.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(request.method()==='GET'&&originalPath.test(path)) originals.push(path);
  });
}

async function makeVideo(page){
  const bytes=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=192;canvas.height=108;
    const painter=canvas.getContext('2d');
    const stream=canvas.captureStream(24);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const pieces=[];
    let frames=0;
    recorder.addEventListener('dataavailable',event=>pieces.push(event.data));
    try{
      const stopped=new Promise(resolve=>recorder.addEventListener('stop',resolve,{once:true}));
      recorder.start();
      const timer=setInterval(()=>{
        painter.fillStyle=frames%2?'#326357':'#78a571';
        painter.fillRect(0,0,192,108);
        if(++frames===14){clearInterval(timer);recorder.stop();}
      },50);
      await stopped;
      return Array.from(new Uint8Array(await new Blob(pieces,{type:'video/webm'}).arrayBuffer()));
    }finally{ for(const track of stream.getTracks()) track.stop(); }
  });
  return Buffer.from(bytes);
}

async function joinAs(page,name){
  await page.goto(local.url);
  await button(page,name+'で体験').click();
  await page.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
}

try{
  const context=await browser.newContext({viewport:{width:1280,height:850}});
  trackOriginals(context);
  const manager=await context.newPage();
  await manager.goto(local.url+'/manage');
  await field(manager,'ユーザー名').fill('admin');
  await manager.locator('#auth-form').getByLabel('パスワード',{exact:true}).fill('0000');
  await button(manager,'ログイン').click();
  await manager.locator('#account-list').getByRole('button',{name:/TowaNote 公式/}).click();
  await button(manager,'グループを作成').click();
  const dialog=manager.getByRole('dialog');
  await field(dialog,'グループ名').fill(roomName);
  await dialog.getByRole('radio',{name:/パスワード付き/}).check();
  await field(dialog,'参加パスワード').fill('business-file-test');
  await button(dialog,'作成').click();
  const group=manager.locator('.item-card').filter({hasText:roomName});
  await button(group,'招待').click();
  const invite=await dialog.locator('input[type=url]').inputValue();
  await button(dialog,'閉じる').click();

  const member=await context.newPage();
  await joinAs(member,'秋山 玲奈');
  await member.goto(invite);
  const join=member.getByRole('dialog');
  await field(join,'ルームのパスワード').fill('business-file-test');
  await button(join,'参加する').click();
  await member.getByRole('heading',{name:roomName,level:1}).waitFor();

  const png=Buffer.from(await member.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=360;canvas.height=240;
    const painter=canvas.getContext('2d');
    painter.fillStyle='#567655';
    painter.fillRect(0,0,360,240);
    return canvas.toDataURL().split(',')[1];
  }),'base64');
  await member.locator('#attachment-input').setInputFiles({name:'利用者画像.png',mimeType:'image/png',buffer:png});
  await member.locator('#upload-preview').getByText('利用者画像.png',{exact:true}).waitFor();
  await button(member,'送信').click();
  await member.getByRole('article').locator('img[src$="/preview"]').waitFor();

  await manager.bringToFront();
  await button(group,'会話を開く').click();
  const incoming=manager.getByRole('article').filter({has:manager.locator('img[src$="/preview"]')});
  await incoming.waitFor();
  const incomingImage=incoming.locator('img[src$="/preview"]');
  const incomingUrl=(await incomingImage.getAttribute('src')).replace(/\/preview$/,'');
  assert.match(incomingUrl,/\/api\/manage\/accounts\/[^/]+\/conversations\/[^/]+\/attachments\/[0-9a-f-]{36}$/);
  const dimensions=await incomingImage.evaluate(async image=>{await image.decode();return [image.naturalWidth,image.naturalHeight];});
  assert.ok(dimensions[0]>0&&dimensions[0]<=192&&dimensions[1]>0&&dimensions[1]<=128);
  assert.deepEqual(originals,[]);
  await incomingImage.evaluate(image=>{image.dataset.preservedDuringNewMessage='yes';});
  await incomingImage.click({button:'right'});
  assert.equal(await manager.locator('dialog[open]').count(),0);
  await member.locator('#composer-text').fill('画像を開いたまま受信する新着');
  await button(member,'送信').click();
  await manager.getByRole('article').getByText('画像を開いたまま受信する新着',{exact:true}).waitFor();
  assert.equal(await incomingImage.getAttribute('data-preserved-during-new-message'),'yes');

  const reply=field(manager,'返信メッセージ');
  await reply.fill('失敗後も保持する下書き');
  await field(manager,'添付ファイルを選択').setInputFiles({name:'不正.exe',mimeType:'application/octet-stream',buffer:Buffer.from('bad')});
  await manager.getByText(/PNG・JPEG・WebP/).waitFor();
  assert.equal(await reply.inputValue(),'失敗後も保持する下書き');
  await reply.fill('');

  await field(manager,'添付ファイルを選択').setInputFiles({name:'運営資料.txt',mimeType:'text/plain',buffer:Buffer.from('Business attachment test')});
  await manager.locator('.business-upload-chip').getByText('運営資料.txt',{exact:true}).waitFor();
  assert.equal(await button(manager,'スタンプを開く').isDisabled(),true);
  await button(manager,'送信').click();
  const outgoing=manager.getByRole('article').filter({hasText:'運営資料.txt'}).last();
  await outgoing.waitFor();
  assert.equal(await outgoing.locator('p').count(),0);

  await member.reload();
  await member.getByRole('heading',{name:roomName,level:1}).waitFor();
  const received=member.getByRole('article').filter({hasText:'運営資料.txt'}).last();
  const document=received.getByRole('link',{name:/運営資料\.txt/});
  await document.waitFor();
  assert.equal(await (await member.request.get(local.url+await document.getAttribute('href'))).text(),'Business attachment test');
  assert.equal(await manager.locator('.business-upload-chip').count(),0);
  console.log('Business attachments UI: member image, scoped preview, failed draft retention and attachment-only operator document passed.');

  await member.setViewportSize({width:390,height:844});
  const details=member.locator('#details');
  if (!await details.isVisible()) await member.locator('.detail-trigger').click();
  await details.getByRole('tab',{name:'共有',exact:true}).click();
  await details.getByRole('tab',{name:'ファイル',exact:true}).click();
  const history=details.locator('.library-list');
  const search=details.getByRole('searchbox',{name:'ファイル名で検索',exact:true});
  const searchDocument=history.getByRole('link',{name:/運営資料\.txt/});
  await searchDocument.waitFor();
  await search.fill('不存在%');
  await search.press('Enter');
  await history.getByText('該当するファイルはありません。',{exact:true}).waitFor();
  assert.equal(await search.evaluate(field=>document.activeElement===field),true);
  await search.fill('運営資料.TXT');
  await member.route(routeUrl=>routeUrl.pathname.endsWith('/library') && routeUrl.searchParams.get('q')==='運営資料.TXT',
    route=>route.fulfill({status:503,json:{error:'Test failure'}}),{times:1});
  await button(details,'検索').click();
  await history.getByText('共有履歴を読み込めませんでした',{exact:true}).waitFor();
  assert.equal(await search.inputValue(),'運営資料.TXT');
  await button(history,'もう一度試す').click();
  await searchDocument.waitFor();
  const staleStarted=Promise.withResolvers();
  const releaseStale=Promise.withResolvers();
  const staleQuery=routeUrl=>routeUrl.pathname.endsWith('/library') && routeUrl.searchParams.get('q')==='古い検索';
  await member.route(staleQuery,async route=>{
    staleStarted.resolve();
    await releaseStale.promise;
    await route.continue();
  },{times:1});
  await search.fill('古い検索');
  await search.press('Enter');
  await staleStarted.promise;
  try {
    await search.fill('運営資料.TXT');
    await search.press('Enter');
    await searchDocument.waitFor();
  } finally {
    const response=member.waitForResponse(item=>staleQuery(new URL(item.url())));
    releaseStale.resolve();
    await (await response).finished();
  }
  assert.equal(await history.getByText('該当するファイルはありません。',{exact:true}).count(),0);
  assert.equal(await searchDocument.isVisible(),true);

  const imeStarted=Promise.withResolvers();
  const releaseIme=Promise.withResolvers();
  const imeQuery=routeUrl=>routeUrl.pathname.endsWith('/library') && routeUrl.searchParams.get('q')==='変換前';
  await member.route(imeQuery,async route=>{
    imeStarted.resolve();
    await releaseIme.promise;
    await route.continue();
  },{times:1});
  await search.fill('変換前');
  await search.press('Enter');
  await imeStarted.promise;
  try {
    await search.dispatchEvent('compositionstart');
    await search.fill('変換中の入力');
    const response=member.waitForResponse(item=>imeQuery(new URL(item.url())));
    releaseIme.resolve();
    await (await response).finished();
    await member.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await search.getAttribute('data-library-composing'),'');
  } finally {
    releaseIme.resolve();
  }
  await search.dispatchEvent('compositionend');
  await history.getByText('該当するファイルはありません。',{exact:true}).waitFor();
  assert.equal(await search.inputValue(),'変換中の入力');
  await search.fill('運営資料.TXT');
  await search.press('Enter');
  await searchDocument.waitFor();
  await details.getByRole('tab',{name:'画像',exact:true}).click();
  await history.locator('img[src$="/preview"]').waitFor();
  assert.deepEqual(originals,[]);
  assert.equal(await search.inputValue(),'');
  await details.getByRole('tab',{name:'ファイル',exact:true}).click();
  assert.equal(await search.inputValue(),'運営資料.TXT');
  await button(details,'検索を解除').click();
  await searchDocument.waitFor();
  assert.equal(await search.inputValue(),'');
  assert.equal(await search.evaluate(field=>document.activeElement===field),true);
  assert.equal(await details.evaluate(panel=>panel.scrollWidth<=panel.clientWidth),true);
  console.log('Attachment library UI: filename search, kind-specific state, IME, stale responses, retry and clear at mobile width passed.');

  await manager.bringToFront();
  const video=await makeVideo(manager);
  await field(manager,'添付ファイルを選択').setInputFiles({name:'静止画を先に表示.webm',mimeType:'video/webm',buffer:video});
  await manager.locator('.business-upload-chip').getByText('静止画を先に表示.webm',{exact:true}).waitFor();
  await button(manager,'送信').click();
  await member.bringToFront();
  await member.reload();
  await member.getByRole('heading',{name:roomName,level:1}).waitFor();
  const videoMessage=member.getByRole('article').filter({hasText:'静止画を先に表示.webm'});
  const videoThumb=videoMessage.locator('img[src$="/preview"]');
  await videoThumb.waitFor();
  const videoOriginal=(await videoThumb.getAttribute('src')).replace(/\/preview$/,'');
  await videoThumb.evaluate(image=>image.decode());
  assert.ok(!originals.includes(videoOriginal));
  const openVideo=videoMessage.getByRole('button',{name:/再生/});
  const delivered=member.waitForResponse(response=>new URL(response.url()).pathname===videoOriginal);
  await openVideo.click();
  const mediaResponse=await delivered;
  assert.ok([200,206].includes(mediaResponse.status()));
  await member.locator('video[src="'+videoOriginal+'"]').waitFor();
  console.log('Video thumbnail UI: generated from the uploaded clip, no original GET before play, and original stream requested after play.');
  await context.close();
}finally{
  await browser.close();
  await local.stop();
}
