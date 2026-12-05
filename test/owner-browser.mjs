import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const remote=process.env.TOWANOTE_TEST_ORIGIN;
const local=remote?null:await fixture();
const origin=remote || local.url;
const prefix=remote?'/demo':'';
const browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const heading=(scope,name)=>scope.getByRole('heading',{name,exact:true});

try {
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  if (remote) {
    const regular=await context.newPage();
    await regular.goto(origin+'/owner');
    await button(regular,'Googleでログイン').waitFor();
    assert.equal((await context.request.get(origin+'/api/owner/overview')).status(),401);
    const google = await regular.evaluate(async () => {
      const response = await fetch('/auth/google/start',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({siteOwner:true})});
      return {status:response.status,location:(await response.json()).location};
    });
    assert.equal(google.status,200);
    const oauth = new URL(google.location);
    assert.equal(oauth.origin,'https://accounts.google.com');
    assert.equal(oauth.searchParams.get('redirect_uri'),origin+'/auth/google/callback');
    assert.equal(oauth.searchParams.get('prompt'),'select_account');
    assert.equal(oauth.searchParams.get('code_challenge_method'),'S256');
    await regular.close();
  }
  const member=await context.newPage();
  await member.goto(origin+(prefix || '/'));
  await button(member,'秋山 玲奈で体験').click();
  await heading(member,'全社連絡').waitFor();
  assert.equal((await context.request.get(origin+prefix+'/api/owner/overview')).status(),401);

  const incoming=member.getByRole('article').filter({hasText:'全体ミーティング'}).first();
  await incoming.click({button:'right'});
  const memberDialog=member.getByRole('dialog');
  await button(memberDialog,'通報する').click();
  await memberDialog.getByLabel('補足（任意）',{exact:true}).fill('サイト管理の動作確認');
  await button(memberDialog,'通報を送信').click();
  await member.getByText('通報を受け付けました。',{exact:true}).waitFor();

  const business=await context.newPage();
  await business.goto(origin+prefix+'/manage');
  await business.getByLabel('ユーザー名',{exact:true}).fill('admin');
  await business.locator('#auth-form').getByLabel('パスワード',{exact:true}).fill('0000');
  await button(business,'ログイン').click();
  await business.locator('#account-list').getByRole('button',{name:/TowaNote 公式/}).waitFor();
  assert.equal((await context.request.get(origin+prefix+'/api/owner/overview')).status(),401);

  const owner=await context.newPage();
  await owner.goto(origin+prefix+'/owner');
  await button(owner,'テスト管理画面を開く').click();
  await heading(owner,'概要').waitFor();
  await owner.getByText('未対応の通報',{exact:true}).waitFor();
  await button(owner,'通報').click();
  const report=owner.getByRole('row').filter({hasText:'サイト管理の動作確認'});
  await report.getByText('未対応',{exact:true}).waitFor();
  await button(report,'対応済みにする').click();
  const ownerDialog=owner.getByRole('dialog');
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('内容を確認したため');
  await button(ownerDialog,'確定').click();
  await report.getByText('対応済み',{exact:true}).waitFor();

  await button(owner,'利用者').click();
  const user=owner.getByRole('row').filter({hasText:'秋山 玲奈'});
  await user.getByText('有効',{exact:true}).waitFor();
  await button(user,'秋山 玲奈の利用を停止').click();
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('利用停止の確認');
  await button(ownerDialog,'確定').click();
  await user.getByText('停止中',{exact:true}).waitFor();
  assert.equal((await (await context.request.get(origin+prefix+'/api/session')).json()).me,null);
  await button(user,'秋山 玲奈の利用を再開').click();
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('再開の確認');
  await button(ownerDialog,'確定').click();
  await user.getByText('有効',{exact:true}).waitFor();

  const usersURL=origin+prefix+'/api/owner/users';
  await owner.route(url=>url.href.startsWith(usersURL+'?') || url.href===usersURL,async route=>{
    const response=await route.fetch();
    const data=await response.json();
    const items=data.items.map(item=>item.name==='秋山 玲奈'?{...item,provider:'email-code'}:item);
    await route.fulfill({response,json:{...data,items}});
  },{times:1});
  await button(owner,'利用者').click();
  await user.getByText('メール（確認コード）',{exact:true}).waitFor({timeout:3000});

  await button(owner,'グループ').click();
  const group=owner.getByRole('row').filter({hasText:'全社連絡'});
  await button(group,'全社連絡の新規参加を停止').click();
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('参加停止の確認');
  await button(ownerDialog,'確定').click();
  await group.getByText('停止中',{exact:true}).waitFor();
  await button(group,'全社連絡の新規参加を再開').click();
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('参加再開の確認');
  await button(ownerDialog,'確定').click();
  await group.getByText('有効',{exact:true}).waitFor();

  await button(owner,'Businessアカウント').click();
  const account=owner.getByRole('row').filter({hasText:'TowaNote 公式'});
  assert.equal(await button(owner,'Businessを招待').count(),0);
  assert.equal((await owner.request.get(origin+prefix+'/api/owner/business-invites')).status(),404);
  await button(account,'TowaNote 公式の公式配信を停止').click();
  await ownerDialog.getByLabel('操作理由',{exact:true}).fill('公式配信停止の確認');
  await button(ownerDialog,'確定').click();
  await account.getByText('停止中',{exact:true}).waitFor();
  await button(owner,'操作履歴').click();
  await owner.getByText('公式配信停止の確認',{exact:true}).waitFor();
  await owner.getByText('内容を確認したため',{exact:true}).waitFor();
  await owner.setViewportSize({width:390,height:844});
  await button(owner,'概要').click();
  await heading(owner,'概要').waitFor();
  await owner.getByText('未対応の通報',{exact:true}).waitFor();
  assert(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await button(owner,'ログアウト').click();
  await button(owner,'テスト管理画面を開く').waitFor();
  assert.equal((await context.request.get(origin+prefix+'/api/owner/overview')).status(),401);
  console.log('Platform owner: member and Business isolation, reporting, reversible access, campaign controls, audit and mobile passed.');
} finally {
  await browser.close();
  await local?.stop();
}
