import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const local=await fixture();
const browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const roomName='Business添付UI検証';

async function joinAs(page,name){
  await page.goto(local.url);
  await button(page,name+'で体験').click();
  await page.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
}

try{
  const context=await browser.newContext({viewport:{width:1280,height:850}});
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

  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJr7WQAAAABJRU5ErkJggg==','base64');
  await member.locator('#attachment-input').setInputFiles({name:'利用者画像.png',mimeType:'image/png',buffer:png});
  await member.locator('#upload-preview').getByText('利用者画像.png',{exact:true}).waitFor();
  await button(member,'送信').click();
  await member.getByRole('article').getByRole('img',{name:'利用者画像.png'}).waitFor();

  await manager.bringToFront();
  await button(group,'会話を開く').click();
  const incoming=manager.getByRole('article').filter({has:manager.getByRole('img',{name:'利用者画像.png'})});
  await incoming.waitFor();
  const incomingUrl=await incoming.getByRole('link').getAttribute('href');
  assert.match(incomingUrl,/\/api\/manage\/accounts\/[^/]+\/conversations\/[^/]+\/attachments\/[0-9a-f-]{36}$/);
  const incomingImage=incoming.getByRole('img');
  assert.equal(await incomingImage.evaluate(async image=>{await image.decode();return image.naturalWidth;}),1);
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
  await context.close();
}finally{
  await browser.close();
  await local.stop();
}
