import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const remote=process.env.TOWANOTE_TEST_ORIGIN;
const local=remote?null:await fixture();
const origin=remote || local.url;
const demoPrefix=remote?'/demo':'';
const screenshots=process.env.RELAY_SCREENSHOTS;
const browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
const errors=[];
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});

async function joinAs(page,name) {
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+(demoPrefix || '/'));
  await button(page,name+'で体験').click();
  await page.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
}

async function pickSticker(page,id,query,version) {
  await button(page,'スタンプを開く').click();
  const dialog=page.getByRole('dialog',{name:'スタンプ',exact:true});
  await dialog.waitFor();
  assert.equal(await dialog.locator('.towa-sticker-choice').count(),50);
  await field(dialog,'キャラクター').selectOption(id.split(':')[0]);
  await field(dialog,'スタンプの言葉で検索').fill(query);
  const choice=dialog.locator('.towa-sticker-choice[data-sticker="'+id+'"]');
  await choice.waitFor();
  assert.equal(await choice.textContent(),'');
  await assertRenderedSticker(choice.locator('.towa-sticker'),id,version,60);
  const choiceWidth=(await choice.boundingBox()).width;
  await choice.click();
  const preview=dialog.locator('.towa-sticker-preview');
  assert.equal(await preview.textContent(),'');
  await assertRenderedSticker(preview.locator('.towa-sticker'),id,version,90);
  assert.ok((await preview.boundingBox()).width>choiceWidth*1.4);
  if (id==='red-panda:morning') {
    const overlay=dialog.locator('.towa-sticker-overlay');
    await preview.click();
    await overlay.waitFor({state:'hidden'});
    assert.equal(await choice.evaluate(node=>node===document.activeElement),true);
    await choice.click();
    assert.equal(await button(dialog,'スタンプの確認を閉じる').evaluate(node=>node===document.activeElement),true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await button(dialog,'スタンプを送信').evaluate(node=>node===document.activeElement),true);
    await page.keyboard.press('Tab');
    assert.equal(await button(dialog,'スタンプの確認を閉じる').evaluate(node=>node===document.activeElement),true);
    await button(dialog,'お気に入りに追加').click();
    await button(dialog,'お気に入りから外す').waitFor();
    await button(dialog,'スタンプの確認を閉じる').click();
    await button(dialog,'お気に入り').click();
    await choice.click();
    await assertRenderedSticker(preview.locator('.towa-sticker'),id,version,160);
  }
  if (screenshots && id==='red-panda:morning') {
    await dialog.screenshot({path:screenshots+'/sticker-picker.png',animations:'disabled'});
  }
  await button(dialog,'スタンプを送信').click();
  await dialog.waitFor({state:'hidden'});
}

async function assertRenderedSticker(sticker,id,version,minimum=100) {
  await sticker.waitFor({state:'visible'});
  const geometry=await sticker.evaluate(async node=>{
    node.scrollIntoView({block:'nearest'});
    const bounds=node.getBoundingClientRect();
    await node.decode();
    return {
      width:bounds.width,height:bounds.height,
      image:node.currentSrc,artWidth:node.naturalWidth,artHeight:node.naturalHeight,
      loading:node.loading,children:node.childNodes.length
    };
  });
  assert(geometry.width>=minimum && geometry.height>=minimum,JSON.stringify(geometry));
  assert.equal(new URL(geometry.image).pathname,'/icons/stickers-v'+version+'/'+id.replace(':','/')+'.webp');
  assert.equal(geometry.artWidth,176);
  assert.equal(geometry.artHeight,176);
  assert.equal(geometry.loading,'lazy');
  assert.equal(geometry.children,0);
}

try {
  const managerContext=await browser.newContext({viewport:{width:1280,height:850}});
  const manager=await managerContext.newPage();
  manager.on('pageerror',error=>errors.push(error.message));
  await manager.goto(origin+demoPrefix+'/manage');
  await field(manager,'ユーザー名').fill('admin');
  await manager.locator('#auth-form').getByLabel('パスワード',{exact:true}).fill('0000');
  await button(manager,'ログイン').click();
  await manager.locator('#account-list').getByRole('button',{name:/TowaNote 公式/}).click();
  await manager.locator('#account-name').getByText('TowaNote 公式',{exact:true}).waitFor();
  async function shareSandbox(context) {
    if (!remote) return;
    const sandbox=(await managerContext.cookies(origin)).filter(cookie=>cookie.name==='__Host-relay_sandbox');
    assert.equal(sandbox.length,1);
    await context.addCookies(sandbox);
  }

  const authorContext=await browser.newContext({viewport:{width:1200,height:800}});
  await shareSandbox(authorContext);
  const author=await authorContext.newPage();
  await joinAs(author,'秋山 玲奈');

  const readerContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  await shareSandbox(readerContext);
  const reader=await readerContext.newPage();
  await joinAs(reader,'田中 直樹');

  await button(reader,'スタンプを開く').tap();
  const mobilePicker=reader.getByRole('dialog',{name:'スタンプ',exact:true});
  await mobilePicker.waitFor();
  assert.equal(await mobilePicker.locator('.towa-sticker-choice').count(),50);
  assert.equal(await mobilePicker.locator('.towa-sticker-grid').evaluate(grid=>grid.scrollWidth<=grid.clientWidth),true);
  assert.equal(await mobilePicker.evaluate(dialog=>dialog.getBoundingClientRect().width<=innerWidth),true);
  await field(mobilePicker,'キャラクター').selectOption('mouse');
  await field(mobilePicker,'スタンプの言葉で検索').fill('承知');
  await button(mobilePicker,'承知しました').tap();
  await assertRenderedSticker(mobilePicker.locator('.towa-sticker-preview .towa-sticker'),'mouse:understood',4,90);
  assert.equal(await mobilePicker.getByRole('button',{name:'閉じる',exact:true}).count(),0);
  assert.equal(await button(mobilePicker,'スタンプを送信').isEnabled(),true);
  await button(mobilePicker,'スタンプの確認を閉じる').tap();
  assert.equal(await button(mobilePicker,'スタンプを送信').isVisible(),false);
  await button(mobilePicker,'承知しました').tap();
  await button(mobilePicker,'お気に入りに追加').tap();
  await button(mobilePicker,'お気に入りから外す').waitFor();
  await button(mobilePicker,'スタンプの確認を閉じる').tap();
  await button(mobilePicker,'お気に入り').tap();
  const savedChoice=mobilePicker.locator('.towa-sticker-choice[data-sticker="mouse:understood"]');
  await savedChoice.tap();
  await reader.waitForFunction(()=>{
    const card=document.querySelector('.towa-sticker-confirm').getBoundingClientRect();
    const confirm=document.querySelector('.towa-sticker-send').getBoundingClientRect();
    return card.height>0 && card.bottom<=innerHeight && confirm.bottom<=innerHeight;
  });
  await button(mobilePicker,'拡大したスタンプから一覧に戻る').tap();
  await savedChoice.waitFor();
  await mobilePicker.getByRole('button',{name:'閉じる',exact:true}).tap();

  await pickSticker(author,'mouse:morning','おはよう',3);
  await pickSticker(author,'rabbit:morning','おはよう',4);
  await pickSticker(author,'red-panda:morning','おはよう',5);
  await button(author,'スタンプを開く').click();
  const recentlyUsed=author.getByRole('dialog',{name:'スタンプ',exact:true});
  await button(recentlyUsed,'履歴').click();
  const recentChoice=recentlyUsed.locator('.towa-sticker-choice[data-sticker="red-panda:morning"]');
  await recentChoice.waitFor();
  assert.equal(await recentlyUsed.locator('.towa-sticker-choice').count(),3);
  await button(recentlyUsed,'閉じる').click();
  const sent=author.locator('#messages').getByRole('article').filter({has:author.getByRole('img',{name:'ウサギのスタンプ「おはようございます」'})}).last();
  await sent.waitFor();
  assert.equal(await sent.locator('.towa-sticker-caption').count(),0);
  await assertRenderedSticker(sent.locator('.towa-sticker'),'rabbit:morning',4);
  if (screenshots) await author.screenshot({path:screenshots+'/sticker-timeline.png',fullPage:false});

  await author.reload();
  await author.locator('#messages').getByRole('img',{name:'ウサギのスタンプ「おはようございます」'}).last().waitFor();
  await reader.reload();
  const received=reader.locator('#messages').getByRole('article').filter({has:reader.getByRole('img',{name:'ウサギのスタンプ「おはようございます」'})}).last();
  await received.waitFor();
  await assertRenderedSticker(received.locator('.towa-sticker'),'rabbit:morning',4);
  const newMorning=reader.locator('#messages .towa-sticker-bubble').filter({
    has:reader.getByRole('img',{name:'レッサーパンダのスタンプ「おはようございます」'})
  }).last();
  assert.equal(await newMorning.textContent(),'');
  await assertRenderedSticker(newMorning.locator('.towa-sticker'),'red-panda:morning',5);
  const artPath='/icons/stickers-v5/red-panda/morning.webp';
  await reader.waitForFunction(()=>Boolean(navigator.serviceWorker?.controller));
  await reader.evaluate(path=>fetch(path).then(response=>response.arrayBuffer()),artPath);
  await reader.waitForFunction(async path=>Boolean(await caches.match(path)),artPath);
  await readerContext.setOffline(true);
  try {
    const contentType=await reader.evaluate(async path=>(await fetch(path)).headers.get('content-type'),artPath);
    assert.match(contentType,/^image\/webp/);
  } finally {
    await readerContext.setOffline(false);
  }
  assert.equal(await reader.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

  await received.dispatchEvent('pointerdown',{pointerType:'touch'});
  await reader.getByRole('dialog',{name:'メッセージのメニュー',exact:true})
    .getByRole('button',{name:'リアクション',exact:true}).tap();
  const reactionDialog=reader.getByRole('dialog',{name:'リアクションを追加',exact:true});
  await reactionDialog.waitFor();
  assert.equal(await reactionDialog.locator('.towa-reaction-choice').count(),25);
  const like=reactionDialog.getByRole('button',{name:'いいねを追加',exact:true});
  assert.match(await like.locator('.towa-reaction-art').evaluate(node=>getComputedStyle(node).backgroundImage),/towa-reactions\.webp/);
  await like.tap();
  await received.getByRole('button',{name:'いいね 1件',exact:true}).waitFor();

  const seeded=reader.getByRole('article').filter({hasText:'全体ミーティング'}).first();
  const seededId=Number((await seeded.getAttribute('id')).slice(2));
  const legacy=await reader.request.post(origin+demoPrefix+'/api/messages/'+seededId+'/reaction',{
    headers:{Origin:origin},
    data:{enabled:true,emoji:'👍'}
  });
  assert.equal(legacy.status(),200);
  await reader.reload();
  await reader.getByRole('article').filter({hasText:'全体ミーティング'}).first()
    .getByRole('button',{name:'👍 1件',exact:true}).waitFor();
  console.log('Member stickers: 50-choice picker, generated lettering, persistence, mobile receive, 25 original and legacy reactions passed.');

  const support=author.locator('#official-contact');
  if (!await support.isVisible()) await author.locator('#workspace-settings').click();
  await support.click();
  await button(author.getByRole('dialog'),'TowaNote 公式').click();
  await author.getByRole('heading',{name:'TowaNote 公式',level:1}).waitFor();
  await pickSticker(author,'cat:thanks','ありがとうございます',4);
  await author.locator('#messages').getByRole('img',{name:'ネコのスタンプ「ありがとうございます」'}).last().waitFor();

  await manager.reload();
  await manager.locator('[data-view=threads]').click();
  await manager.locator('.item-card').getByText('秋山 玲奈',{exact:true}).click();
  await manager.locator('.message-list').getByRole('img',{name:'ネコのスタンプ「ありがとうございます」'}).waitFor();
  await assertRenderedSticker(manager.locator('.message-list .towa-sticker').last(),'cat:thanks',4);

  await pickSticker(manager,'dog:cheer','応援しています',4);
  await manager.locator('.message-list').getByRole('img',{name:'イヌのスタンプ「応援しています！」'}).last().waitFor();
  await assertRenderedSticker(manager.locator('.message-list .towa-sticker').last(),'dog:cheer',4);
  await pickSticker(manager,'owl:schedule','予定を確認',5);
  await assertRenderedSticker(manager.locator('.message-list .towa-sticker').last(),'owl:schedule',5);
  await author.reload();
  await author.locator('#messages').getByRole('img',{name:'イヌのスタンプ「応援しています！」'}).last().waitFor();
  await assertRenderedSticker(
    author.locator('#messages').getByRole('img',{name:'フクロウのスタンプ「予定を確認します」'}).last(),
    'owl:schedule',5);
  console.log('Official direct stickers: member-to-Business and Business-to-member send, history and generated artwork passed.');

  assert.deepEqual(errors,[]);
  await Promise.all([managerContext.close(),authorContext.close(),readerContext.close()]);
} finally {
  await browser.close();
  await local?.stop();
}
