import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const remote=process.env.TOWANOTE_TEST_ORIGIN;
const local=remote?null:await fixture();
const origin=remote || local.url;
const entry=remote?'/demo':'/';
let browser;
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});

async function login(context,name) {
  const page=await context.newPage();
  await page.goto(origin+entry);
  await button(page,name+'で体験').click();
  await page.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
  return page;
}

async function openProfile(page) {
  await page.bringToFront();
  await page.locator('#account').click();
  const profile=page.getByRole('dialog',{name:'プロフィールと設定',exact:true});
  await profile.getByRole('heading',{name:'プロフィール',exact:true}).waitFor();
  return profile;
}

async function saveProfile(page,profile,namesEnabled) {
  const saved=page.waitForResponse(response=>response.url().endsWith('/api/profile') &&
    response.request().method()==='PATCH' && response.ok());
  await button(profile,'プロフィールを保存').click();
  assert.equal((await (await saved).json()).shareGroupReadNames,namesEnabled);
  await button(profile,'閉じる').click();
}

try {
  browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
  const authorContext=await browser.newContext({viewport:{width:1200,height:800}});
  const readerContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const author=await login(authorContext,'秋山 玲奈');
  if (remote) {
    const sandbox=(await authorContext.cookies(origin)).filter(cookie=>cookie.name==='__Host-relay_sandbox');
    assert.equal(sandbox.length,1);
    await readerContext.addCookies(sandbox);
  }
  const reader=await login(readerContext,'田中 直樹');
  const profile=await openProfile(reader);
  const sharing=profile.getByRole('checkbox',{name:/^既読を共有する/});
  const names=profile.getByRole('checkbox',{name:/^グループの既読にニックネームを表示する/});
  if (await sharing.isChecked()) await sharing.uncheck();
  assert(await names.isDisabled());
  await sharing.check();
  assert.equal(await names.isChecked(),false);
  await names.check();
  await saveProfile(reader,profile,true);

  await author.bringToFront();
  const seen=reader.waitForResponse(response=>response.url().endsWith('/api/rooms/general/seen') &&
    response.request().method()==='POST' && response.ok());
  const message='名前付き既読のグループ会話テスト';
  await author.locator('#composer-text').fill(message);
  await button(author,'送信').click();
  const post=author.getByRole('article').filter({hasText:message}).last();
  await post.waitFor();
  const mid=Number((await post.getAttribute('id')).slice(2));
  await reader.bringToFront();
  await reader.reload();
  await reader.getByRole('article').filter({hasText:message}).last().waitFor();
  assert((await seen).request().postDataJSON().id>=mid);

  await author.bringToFront();
  await button(post,'既読を確認').click();
  const receipt=author.getByRole('dialog',{name:'既読の確認',exact:true});
  await receipt.getByRole('heading',{name:'名前を共有した人'}).waitFor();
  await receipt.getByText('田中 直樹',{exact:true}).waitFor();
  assert.equal(await receipt.locator('li').count(),1);
  assert(await receipt.evaluate(dialog=>dialog.getBoundingClientRect().width<=innerWidth));
  await button(receipt,'閉じる').click();

  const staleSettings=await openProfile(reader);
  const secondDevice=await readerContext.newPage();
  await secondDevice.goto(origin+entry);
  await secondDevice.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
  const revoke=await openProfile(secondDevice);
  await revoke.getByRole('checkbox',{name:/^既読を共有する/}).uncheck();
  assert(await revoke.getByRole('checkbox',{name:/^グループの既読にニックネームを表示する/}).isDisabled());
  await saveProfile(secondDevice,revoke,false);
  await reader.bringToFront();
  await staleSettings.getByLabel('ニックネーム',{exact:true}).fill('既読テスト利用者');
  const edited=reader.waitForResponse(response=>response.url().endsWith('/api/profile') &&
    response.request().method()==='PATCH' && response.ok());
  await button(staleSettings,'プロフィールを保存').click();
  const editResponse=await edited;
  assert.equal(Object.hasOwn(editResponse.request().postDataJSON(),'shareGroupReadNames'),false);
  assert.equal(Object.hasOwn(editResponse.request().postDataJSON(),'shareReads'),false);
  assert.equal((await editResponse.json()).shareGroupReadNames,false);
  await reader.getByText('プロフィールを保存しました。',{exact:true}).waitFor();
  assert.equal(await staleSettings.getByRole('checkbox',{name:/^グループの既読にニックネームを表示する/}).isChecked(),false);
  await button(staleSettings,'閉じる').click();
  await author.bringToFront();
  await button(post,'既読を確認').click();
  await receipt.waitFor();
  assert.equal(await receipt.getByText('田中 直樹',{exact:true}).count(),0);
  assert.equal(await receipt.getByText('既読テスト利用者',{exact:true}).count(),0);
  assert.equal(await receipt.getByText('null',{exact:true}).count(),0);
  console.log('Group read receipts: sender-only nickname, mobile consent and cross-tab revocation passed.');
} finally {
  await browser?.close();
  await local?.stop();
}
