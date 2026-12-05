import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const operatorEmail='operator@example.test';
const password='synthetic processor enrollment password';
const ownerEmail='platform-owner@gmail.com';
const providers={
  enabled:['google'],
  async start(_provider,callback,flow,{selectAccount}={}) {
    const url=new URL(callback);
    url.search=new URLSearchParams({code:selectAccount?'site-owner':'regular-member',state:flow.state});
    return url.href;
  },
  async finish(_provider,_callback,url) {
    const isOwner=url.searchParams.get('code')==='site-owner';
    return {
      sub:isOwner?'fixture-owner-subject':'fixture-member-subject',
      email:isOwner?ownerEmail:'member@example.test',
      email_verified:true
    };
  }
};
const {url,stop}=await fixture({demo:false,siteOwnerEmail:ownerEmail,providers});
let browser;
const button=(page,name)=>page.getByRole('button',{name,exact:true});

async function signIn(page,siteOwner=false) {
  const response=await page.request.post(url+'/auth/google/start',{
    headers:{Origin:url},data:siteOwner?{siteOwner:true}:{}
  });
  assert.equal(response.status(),200);
  await page.goto((await response.json()).location);
  assert.equal(new URL(page.url()).pathname,siteOwner?'/owner':'/');
}

async function enroll(page,invite,email=operatorEmail) {
  await page.goto(invite);
  await page.getByRole('heading',{name:'招待された運営者の登録',exact:true}).waitFor();
  assert.equal(new URL(page.url()).hash,'');
  const form=page.locator('#register-form');
  await form.getByLabel('メールアドレス',{exact:true}).fill(email);
  await form.getByLabel('新しいパスワード',{exact:true}).fill(password);
  await button(form,'運営者として登録').click();
  await page.locator('#console').waitFor();
}

async function issueInvite(owner,name) {
  await button(owner,'Businessを招待').click();
  const dialog=owner.getByRole('dialog');
  await dialog.getByLabel('Business名',{exact:true}).fill(name);
  await dialog.getByLabel('発行理由',{exact:true}).fill('閉鎖招待の動作検証');
  await button(dialog,'招待リンクを発行').click();
  const privateLink=dialog.getByLabel('Business招待URL',{exact:true});
  await privateLink.waitFor();
  const invite=await privateLink.inputValue();
  const destination=new URL(invite);
  assert.equal(destination.origin,url);
  assert.equal(destination.pathname,'/manage');
  assert.match(destination.hash,/^#invite=/);
  await button(dialog,'閉じる').click();
  return invite;
}

try {
  browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
  const operator=await browser.newPage();
  await operator.goto(url+'/manage');
  await operator.getByRole('heading',{name:'運営者ログイン',exact:true}).waitFor();
  assert.equal(await operator.locator('#register-form').isVisible(),false);
  await operator.goto(url+'/manage#invite=fixture-invalid-invite');
  await operator.getByText('この招待リンクは利用できません。',{exact:true}).waitFor();
  assert.equal(await operator.locator('#register-form').isVisible(),false);
  const owner=await browser.newPage();
  await signIn(owner,true);
  await owner.getByRole('heading',{name:'概要',exact:true}).waitFor();
  await button(owner,'Businessアカウント').click();
  const revokedName='招待取消の隔離検証';
  const revokedInvite=await issueInvite(owner,revokedName);
  await button(owner,revokedName+'の招待を取り消す').click();
  const cancel=owner.getByRole('dialog',{name:'Business招待を取り消す',exact:true});
  await cancel.getByLabel('操作理由',{exact:true}).fill('登録前の取り消しを確認');
  await button(cancel,'確定').click();
  await owner.getByRole('row').filter({hasText:revokedName}).getByText('取消済み',{exact:true}).waitFor();
  const replay=await browser.newPage();
  await replay.goto(revokedInvite);
  await replay.getByText('この招待リンクは利用できません。',{exact:true}).waitFor();
  assert.equal(await replay.locator('#register-form').isVisible(),false);

  const name='本番相当の隔離運営窓口';
  const invite=await issueInvite(owner,name);
  const before=await (await owner.request.get(url+'/api/owner/businesses')).json();
  assert.equal(before.items.length,0);

  await operator.goto(invite);
  await operator.getByRole('heading',{name:'招待された運営者の登録',exact:true}).waitFor();
  const verification=Promise.withResolvers();
  const pauseVerification=async route=>{
    if (route.request().postDataJSON().invite!=='fixture-invalid-replacement') return route.continue();
    await verification.promise;
    await route.continue();
  };
  await operator.route('**/api/manage/invitation',pauseVerification);
  try {
    const waitingForRequest=operator.waitForRequest(request=>request.url().endsWith('/api/manage/invitation') &&
      request.postDataJSON()?.invite==='fixture-invalid-replacement');
    await operator.goto(url+'/manage#invite=fixture-invalid-replacement');
    await waitingForRequest;
    assert.equal(await operator.locator('#register-form').isVisible(),false);
    assert.equal(await operator.locator('#register-email').inputValue(),'');
  } finally {
    verification.resolve();
  }
  await operator.getByText('この招待リンクは利用できません。',{exact:true}).waitFor();
  await operator.unroute('**/api/manage/invitation',pauseVerification);
  await enroll(operator,invite);
  await operator.locator('#account-name').getByText(name,{exact:true}).waitFor();
  await operator.locator('#account-summary').getByText(/オーナーとして管理中/).waitFor();
  await replay.goto(invite);
  await replay.getByText('この招待リンクは利用できません。',{exact:true}).waitFor();
  assert.equal(await replay.locator('#register-form').isVisible(),false);
  await replay.close();

  await button(owner,'最新に更新').click();
  const created=await (await owner.request.get(url+'/api/owner/businesses')).json();
  assert.equal(created.items.length,1);
  assert.equal(created.items[0].name,name);
  assert.equal((await owner.request.get(url+'/api/manage/accounts')).status(),401);
  assert.equal((await operator.request.get(url+'/api/owner/overview')).status(),401);
  await button(operator,'ログアウト').click();
  const login=operator.locator('#auth-form');
  await login.getByLabel('メールアドレス',{exact:true}).fill(operatorEmail);
  await login.getByLabel('パスワード',{exact:true}).fill(password);
  await button(login,'ログイン').click();
  await operator.locator('#account-name').getByText(name,{exact:true}).waitFor();

  const member=await browser.newPage();
  await signIn(member);
  const nickname='隔離検証の利用者';
  await member.getByLabel('ニックネーム',{exact:true}).fill(nickname);
  await button(member,'この名前ではじめる').click();
  const contact=member.locator('#official-contact');
  if (!await contact.isVisible()) await member.locator('#workspace-settings').click();
  await contact.click();
  await button(member.getByRole('dialog'),name).click();
  await member.getByRole('heading',{name,level:1}).waitFor();
  const fromMember='会員から運営者への添付テスト';
  await member.locator('#attachment-input').setInputFiles({
    name:'会員資料.txt',mimeType:'text/plain',buffer:Buffer.from(fromMember)
  });
  await member.locator('#upload-preview').getByText('会員資料.txt',{exact:true}).waitFor();
  await button(member,'送信').click();
  await member.getByRole('article').getByRole('link',{name:/会員資料\.txt/}).waitFor();

  await operator.bringToFront();
  await operator.locator('[data-view=threads]').click();
  await operator.locator('.item-card').getByText(nickname,{exact:true}).click();
  const incoming=operator.getByRole('article').getByRole('link',{name:/会員資料\.txt/});
  const incomingPath=await incoming.getAttribute('href');
  assert.equal(await (await operator.request.get(url+incomingPath)).text(),fromMember);
  const fromBusiness='運営者から会員への添付テスト';
  await operator.getByLabel('添付ファイルを選択',{exact:true}).setInputFiles({
    name:'運営資料.txt',mimeType:'text/plain',buffer:Buffer.from(fromBusiness)
  });
  await operator.locator('.business-upload-chip').getByText('運営資料.txt',{exact:true}).waitFor();
  await button(operator,'送信').click();
  await operator.getByRole('article').getByRole('link',{name:/運営資料\.txt/}).waitFor();
  await member.bringToFront();
  await member.reload();
  const reply=member.getByRole('article').getByRole('link',{name:/運営資料\.txt/});
  const replyPath=await reply.getAttribute('href');
  assert.equal(await (await member.request.get(url+replyPath)).text(),fromBusiness);
  assert.equal((await member.request.get(url+'/api/owner/business-invites')).status(),401);
  console.log('Business enrollment: private owner invitation, one-use registration, operator re-login, three-role isolation, and two-way file transfer passed with live-mode settings and isolated storage.');
} finally {
  await browser?.close();
  await stop();
}
