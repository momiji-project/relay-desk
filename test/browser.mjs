import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';
import { makeCloudflareMailer, notificationSender } from '../delivery.mjs';

const out = process.env.RELAY_SCREENSHOTS;
const {url,stop} = await fixture();
let browser;
try {
  browser = await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
  const issues = [];
  if (out) await mkdir(out,{recursive:true});
  const signIn = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  await signIn.route('**/api/session',route=>route.fulfill({json:{providers:['google','line'],emailAvailable:true}}));
  await signIn.route('**/api/auth/email/login',route=>route.fulfill({
    status:401,json:{error:'メールアドレスまたはパスワードを確認してください。'}
  }));
  await signIn.goto(url);
  await signIn.getByRole('heading',{name:'TowaNoteにログイン'}).waitFor();
  assert.equal(await signIn.locator('.login-demo').count(),0);
  assert.equal(await signIn.getByRole('navigation',{name:'サービスが使えないとき',exact:true}).count(),0);
  assert.equal(await signIn.getByText('グループの会話も、',{exact:false}).count(),0);
  assert.deepEqual(await signIn.locator('[data-auth-provider]').evaluateAll(buttons=>buttons.map(button=>button.dataset.authProvider)),['google','line']);
  assert.equal(await signIn.locator('#email-login').isVisible(),false);
  if (out) await signIn.screenshot({path:out+'/production-login.png',fullPage:true});
  await signIn.getByRole('link',{name:'メールでログインはこちら'}).click();
  assert.equal(await signIn.evaluate(()=>document.activeElement.id),'login-email');
  await signIn.getByLabel('メールアドレス',{exact:true}).fill('login@example.com');
  await signIn.getByLabel('パスワード',{exact:true}).fill('Incorrect-Password!');
  await signIn.getByRole('button',{name:'ログイン',exact:true}).click();
  await signIn.getByRole('alert').getByText('メールアドレスまたはパスワードを確認してください。').waitFor();
  assert(await signIn.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await signIn.close();
  console.log('Production sign-in: provider placement, email link, focus and error feedback passed.');

  const recoveryOwner=await browser.newContext();
  const recoveryMember=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  try {
    const headers={Origin:url};
    const ownerLogin=await recoveryOwner.request.post(url+'/api/owner/demo',{headers,data:{}});
    assert.equal(ownerLogin.status(),200);
    const officialLineUrl='https://line.me/R/ti/p/%40dummy-recovery';
    const statusUrl='https://status.example.com/service';
    const attempts=[];
    recoveryMember.on('request',request=>{
      if ([officialLineUrl,statusUrl].includes(request.url())) attempts.push(request.url());
    });
    const writeRecovery=async data=>{
      const response=await recoveryOwner.request.put(url+'/api/owner/recovery',{headers,data});
      assert.equal(response.status(),200);
      return response.json();
    };
    const saved=await writeRecovery({officialLineUrl,statusUrl,revision:0});
    const visitor=await recoveryMember.newPage();
    await visitor.goto(url);
    const recovery=visitor.getByRole('navigation',{name:'サービスが使えないとき',exact:true});
    const line=recovery.getByRole('link',{name:'緊急連絡用LINEを開く',exact:true});
    const status=recovery.getByRole('link',{name:'障害情報を見る',exact:true});
    await line.waitFor();
    assert.equal(await line.getAttribute('href'),officialLineUrl);
    assert.equal(await line.getAttribute('target'),'_blank');
    assert.equal(await line.getAttribute('rel'),'noopener noreferrer');
    assert.equal(await status.getAttribute('href'),statusUrl);
    await visitor.getByRole('button',{name:'秋山 玲奈で体験',exact:true}).click();
    await visitor.locator('#account').click();
    const profile=visitor.getByRole('dialog',{name:'プロフィールと設定',exact:true});
    await profile.getByRole('link',{name:'緊急連絡用LINEを開く',exact:true}).waitFor();
    assert.equal(await profile.getByText('未認証',{exact:true}).isVisible(),true);
    const changed=await writeRecovery({officialLineUrl:'',statusUrl,revision:saved.revision});
    await profile.getByRole('button',{name:'閉じる',exact:true}).click();
    await visitor.locator('#account').click();
    await profile.getByRole('link',{name:'障害情報を見る',exact:true}).waitFor();
    assert.equal(await profile.getByRole('link',{name:'緊急連絡用LINEを開く',exact:true}).count(),0);
    await writeRecovery({officialLineUrl:'',statusUrl:'',revision:changed.revision});
    assert.deepEqual(attempts,[]);
    console.log('Recovery links: publish to sign-in and user settings, independent of email, clear, and no automatic external requests passed.');
  } finally {
    await recoveryMember.close();
    await recoveryOwner.close();
  }

  async function signedOutInstall({userAgent,platform,touchPoints,installed,invite}) {
    const context=await browser.newContext({userAgent,viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block'});
    await context.addInitScript(({platform,touchPoints,installed})=>{
      Object.defineProperty(navigator,'platform',{value:platform,configurable:true});
      Object.defineProperty(navigator,'maxTouchPoints',{value:touchPoints,configurable:true});
      Object.defineProperty(navigator,'standalone',{value:installed,configurable:true});
    },{platform,touchPoints,installed});
    const page=await context.newPage();
    await page.route('**/api/session',route=>route.fulfill({json:{providers:['google','line'],emailAvailable:true}}));
    await page.goto(invite?url+'/?invite='+invite:url);
    await page.getByRole('heading',{name:'TowaNoteにログイン'}).waitFor();
    return {context,page};
  }
  const signedOutIPhoneUserAgent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';
  const signedOutIPhone=await signedOutInstall({
    userAgent:signedOutIPhoneUserAgent,platform:'iPhone',touchPoints:5,installed:false
  });
  const loginInstall=signedOutIPhone.page.getByRole('button',{name:'ホーム画面に追加',exact:true});
  await loginInstall.waitFor();
  await loginInstall.click();
  await signedOutIPhone.page.getByRole('dialog',{name:'ホーム画面に追加',exact:true})
    .getByText(/共有ボタンを押し.*ホーム画面に追加.*ウェブアプリとして開く/).waitFor();
  await signedOutIPhone.context.close();
  const installedIPhone=await signedOutInstall({
    userAgent:signedOutIPhoneUserAgent,platform:'iPhone',touchPoints:5,installed:true
  });
  assert.equal(await installedIPhone.page.locator('#login-install').isVisible(),false);
  await installedIPhone.context.close();
  const invitingIPhone=await signedOutInstall({
    userAgent:signedOutIPhoneUserAgent,platform:'iPhone',touchPoints:5,installed:false,invite:'a'.repeat(32)
  });
  assert.equal(await invitingIPhone.page.locator('#login-install').isVisible(),false);
  assert.equal(await invitingIPhone.page.getByRole('button',{name:'LINEでログイン',exact:true}).isVisible(),true);
  await invitingIPhone.context.close();

  const chromiumInstall=await signedOutInstall({
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    platform:'MacIntel',touchPoints:0,installed:false
  });
  assert.equal(await chromiumInstall.page.locator('#login-install').isVisible(),false);
  await chromiumInstall.page.evaluate(()=>{
    window.__installPromptCount=0;
    const event=new Event('beforeinstallprompt',{cancelable:true});
    Object.defineProperties(event,{
      prompt:{value:async()=>{window.__installPromptCount++;}},
      userChoice:{value:Promise.resolve({outcome:'accepted'})}
    });
    window.dispatchEvent(event);
  });
  await chromiumInstall.page.getByRole('button',{name:'ホーム画面に追加',exact:true}).click();
  assert.equal(await chromiumInstall.page.evaluate(()=>window.__installPromptCount),1);
  assert.equal(await chromiumInstall.page.locator('#login-install').isVisible(),false);
  await chromiumInstall.context.close();
  const macSafari=await signedOutInstall({
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15',
    platform:'MacIntel',touchPoints:0,installed:false
  });
  await macSafari.page.getByRole('button',{name:'Dockに追加',exact:true}).click();
  await macSafari.page.getByRole('dialog',{name:'Dockに追加',exact:true}).getByText(/「ファイル」メニュー.*「Dockに追加」/).waitFor();
  await macSafari.context.close();
  console.log('Signed-out install: iPhone guidance, installed hiding, Mac Safari menu and Chromium prompt passed.');

  const authMail = [];
  const emailClient = await fixture({demo:false,emailSettings:{codeKey:'browser-test-email-key-0000000000000000'},
    sendMail:async mail=>{authMail.push(mail);}});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await page.goto(emailClient.url);
    await page.getByRole('link',{name:'メールでログインはこちら'}).click();
    const address = page.getByLabel('メールアドレス',{exact:true});
    assert.equal(await address.evaluate(input=>input===document.activeElement),true);
    await address.fill('browser-member@towanote.invalid');
    await page.getByRole('button',{name:'確認コードを送る'}).click();
    const confirm = page.getByRole('form',{name:'確認コードでログイン'});
    const code = confirm.getByLabel('確認コード（6桁）');
    await code.waitFor();
    assert.equal(await code.evaluate(input=>input===document.activeElement),true);
    assert.equal(authMail.length,1);
    const expected = authMail[0].text.match(/\b\d{6}\b/)[0];
    await code.fill(expected === '000000' ? '111111' : '000000');
    await confirm.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByRole('alert').getByText('確認コードが違うか、有効期限が切れています。').waitFor();
    await code.fill(expected);
    await confirm.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByLabel('ニックネーム',{exact:true}).waitFor();
    const {me} = await (await page.request.get(emailClient.url+'/api/session')).json();
    assert.equal(me.provider,'email-code');
    assert(me.needsProfile);
    await page.close();
    console.log('Email sign-in: mobile entry, focused confirmation, error recovery and member session passed.');
  } finally {
    await emailClient.stop();
  }

  const notificationMails = [];
  const notificationsApp = await fixture({sendMail:makeCloudflareMailer({
    async send(mail) {
      notificationMails.push(mail);
      return {messageId:'browser-test-'+notificationMails.length};
    }
  })});
  const notificationRecipient = await browser.newPage();
  const notificationAuthor = await browser.newPage();
  try {
    const appUrl = notificationsApp.url;
    const notificationAddress = 'browser-notifications@towanote.invalid';
    await notificationRecipient.goto(appUrl);
    await notificationRecipient.getByRole('button',{name:'秋山 玲奈で体験',exact:true}).click();
    await notificationRecipient.locator('#account').click();
    const receiveByEmail = notificationRecipient.getByRole('radio',{name:/メールで受け取る/});
    await receiveByEmail.waitFor();
    assert.equal(await receiveByEmail.isEnabled(),false);
    await notificationRecipient.getByLabel('認証用メールアドレス').fill(notificationAddress);
    await notificationRecipient.getByRole('button',{name:'認証メールを送る',exact:true}).click();
    const verification = notificationRecipient.getByRole('dialog',{name:'メールアドレスを認証',exact:true});
    await verification.waitFor();
    const confirmationMail = notificationMails[0];
    assert.equal(confirmationMail.to,notificationAddress);
    await verification.getByLabel('確認コード',{exact:true}).fill(confirmationMail.text.match(/\b\d{6}\b/)[0]);
    await verification.getByRole('button',{name:'認証する',exact:true}).click();
    const outageConsent=notificationRecipient.getByRole('checkbox',{name:/障害・メンテナンスの連絡/});
    const updatesConsent=notificationRecipient.getByRole('checkbox',{name:/運営からの新着情報/});
    const saveConsent=async()=>{
      const pending=notificationRecipient.waitForResponse(response=>
        response.url()===appUrl+'/api/contact' && response.request().method()==='PATCH');
      await notificationRecipient.getByRole('button',{name:'受け取り方を保存',exact:true}).click();
      const response=await pending;
      assert.equal(response.status(),200);
      return response.json();
    };
    await outageConsent.check();
    assert.equal(await updatesConsent.isChecked(),false);
    const initialConsent=await saveConsent();
    assert.equal(initialConsent.outage,true);
    assert.equal(initialConsent.updates,false);
    await receiveByEmail.check();
    const saveNotifications = notificationRecipient.getByRole('button',{name:'通知設定を保存',exact:true});
    const testNotice=notificationRecipient.getByRole('button',{name:'テスト通知を送る',exact:true});
    assert.equal(await testNotice.isVisible(),false);
    await saveNotifications.click();
    await notificationRecipient.getByText('通知設定を保存しました。',{exact:true}).waitFor();
    await testNotice.click();
    await notificationRecipient.getByText(/テストメールを送信しました/).waitFor();
    assert.equal(notificationMails[1].to,notificationAddress);

    await notificationAuthor.goto(appUrl);
    await notificationAuthor.getByRole('button',{name:'佐藤 美咲で体験',exact:true}).click();
    await notificationAuthor.locator('#desk').waitFor();
    const request = notificationAuthor.request;
    const headers = {Origin:appUrl};
    const conversation = await request.post(appUrl+'/api/dm',{headers,data:{peer:'aki'}});
    assert.equal(conversation.status(),200);
    const {room} = await conversation.json();
    const sendMessage = body => request.post(appUrl+'/api/rooms/'+room+'/messages',{headers,data:{body}});
    assert.equal((await sendMessage('メールのプレビューには表示しない個別チャット')).status(),201);
    assert.deepEqual(notificationMails.slice(2),[{
      from:{email:notificationSender,name:'TowaNote'},to:notificationAddress,
      subject:'TowaNoteに新しいお知らせがあります',text:'TowaNoteに新しいお知らせがあります。\n'+appUrl+'/'
    }]);

    await notificationRecipient.getByRole('radio',{name:/通知しない/}).check();
    assert.equal(await testNotice.isDisabled(),true);
    const notificationOptionSaved = notificationRecipient.waitForResponse(response=>
      response.url()===appUrl+'/api/notifications' && response.request().method()==='PATCH');
    await saveNotifications.click();
    assert.equal((await notificationOptionSaved).status(),200);
    const preferences = await (await notificationRecipient.request.get(appUrl+'/api/notifications')).json();
    assert.equal(preferences.mode,'off');
    assert.equal(await testNotice.isVisible(),false);
    assert.equal((await sendMessage('メール通知停止後の個別チャット')).status(),201);
    assert.equal(notificationMails.length,3);
    await notificationRecipient.reload();
    await notificationRecipient.locator('#account').click();
    await outageConsent.waitFor();
    assert.equal(await outageConsent.isChecked(),true);
    assert.equal(await updatesConsent.isChecked(),false);
    await updatesConsent.check();
    await outageConsent.uncheck();
    const changedConsent=await saveConsent();
    assert.equal(changedConsent.outage,false);
    assert.equal(changedConsent.updates,true);
    const retainedMode=await (await notificationRecipient.request.get(appUrl+'/api/notifications')).json();
    assert.equal(retainedMode.mode,'off');
    console.log('Email notifications: verified contact, fixed text, delivery opt-out and independent outage/news consent passed with the mail transport stub.');
  } finally {
    await notificationAuthor.close();
    await notificationRecipient.close();
    await notificationsApp.stop();
  }

  const operatorSignIn = await browser.newPage();
  await operatorSignIn.route('**/api/manage/session',route=>route.fulfill({json:{me:null,demo:false}}));
  await operatorSignIn.goto(url+'/manage');
  const operatorEmail = operatorSignIn.getByRole('textbox',{name:'メールアドレス',exact:true});
  await operatorEmail.fill('admin');
  await operatorSignIn.getByRole('button',{name:'ログイン',exact:true}).click();
  assert.match(await operatorEmail.evaluate(input=>input.validationMessage),/テスト用ログインはこちら/);
  assert.equal(await operatorSignIn.getByRole('link',{name:'テスト用ログインはこちら'}).getAttribute('href'),'/demo/manage');
  await operatorEmail.fill('operator@example.test');
  assert.equal(await operatorEmail.evaluate(input=>input.validity.valid),true);
  await operatorSignIn.close();
  console.log('Operator sign-in: test entry and guidance for the test username passed.');

  const member = await fixture({
    demo:false,
    providers:{
      enabled:['line'],
      async start(provider, callback, flow) { return callback+'?code=local-test&state='+flow.state; },
      async finish() { return {sub:'nickname-browser-test'}; }
    }
  });
  try {
    const onboardingContext=await browser.newContext({serviceWorkers:'block'});
    const page=await onboardingContext.newPage();
    await page.goto(member.url);
    await page.getByRole('button',{name:'LINEでログイン'}).click();
    const nickname = page.getByLabel('ニックネーム',{exact:true});
    await nickname.focus();
    const ime = await page.context().newCDPSession(page);
    const reading = 'にほんごのよみて';
    const displayName = '日本語の読み手';
    await ime.send('Input.imeSetComposition',{text:reading,selectionStart:reading.length,selectionEnd:reading.length});
    assert.equal(await nickname.inputValue(),reading);
    await nickname.evaluate(input=>input.form.requestSubmit());
    assert.equal(await nickname.isVisible(),true);
    assert.equal((await (await page.request.get(member.url+'/api/session')).json()).me.needsProfile,true);
    await ime.send('Input.insertText',{text:displayName});
    assert.equal(await nickname.inputValue(),displayName);
    await page.getByRole('button',{name:'この名前ではじめる'}).click();
    await page.getByRole('button',{name:'プロフィールと設定'}).waitFor();
    const {me} = await (await page.request.get(member.url+'/api/session')).json();
    assert.equal(me.name,displayName);
    assert.equal(me.needsProfile,false);
    const intro=page.getByRole('dialog',{name:'はじめてのTowaNote'});
    await intro.getByText('チャット通知はメールでも受け取れます。',{exact:false}).waitFor();
    await intro.getByRole('button',{name:'閉じる',exact:true}).click();
    await intro.waitFor({state:'hidden'});
    const sameAccount=await page.context().newPage();
    await sameAccount.goto(member.url);
    const recurring=sameAccount.getByRole('dialog',{name:'はじめてのTowaNote'});
    await recurring.waitFor();
    const choice=recurring.getByRole('checkbox',{name:'次回から表示しない'});
    const saved=sameAccount.waitForResponse(res=>res.url().endsWith('/api/appearance')&&res.request().method()==='PATCH');
    await choice.check();
    assert.equal((await saved).status(),200);
    await recurring.getByRole('button',{name:'閉じる',exact:true}).click();
    const phone=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',
      storageState:await sameAccount.context().storageState()});
    const fresh=await phone.newPage();
    await fresh.goto(member.url);
    await fresh.locator('#desk').waitFor();
    assert.equal((await (await fresh.request.get(member.url+'/api/session')).json()).appearance.tutorial,'hidden');
    const guide=fresh.getByRole('dialog',{name:'はじめてのTowaNote'});
    assert.equal(await guide.count(),0);
    await fresh.locator('#show-nav').click();
    await fresh.locator('#workspace-settings').click();
    await fresh.getByRole('dialog',{name:'設定',exact:true}).getByRole('button',{name:/使い方/}).click();
    await fresh.getByRole('button',{name:'初回チュートリアルを見る',exact:true}).click();
    await guide.waitFor();
    assert.equal(await guide.getByRole('checkbox',{name:'次回から表示しない'}).isChecked(),true);
    await guide.getByRole('button',{name:'通知の設定を開く'}).click();
    await fresh.getByText('メールで受け取る',{exact:true}).waitFor();
    assert.equal(await fresh.evaluate(()=>document.activeElement.id),'contact-email');
    await phone.close();
    await onboardingContext.close();
    console.log('Japanese nickname and first-use guide: IME, close, persisted opt-out on another device and re-opening from settings passed.');
  } finally {
    await member.stop();
  }

  const newMember = await browser.newPage({viewport:{width:1055,height:760},serviceWorkers:'block'});
  await newMember.addInitScript(() => {
    localStorage.setItem('relay-details-open','1');
    Notification.requestPermission=async()=> 'granted';
    Object.defineProperty(navigator.serviceWorker,'ready',{get:()=>Promise.resolve({pushManager:{
      getSubscription:async()=>null,
      subscribe:async()=>{throw new DOMException('Permission denied','NotAllowedError');}
    }})});
  });
  let notificationWrites=0;
  await newMember.route('**/api/notifications**',route=>{
    if (route.request().method()!=='GET') notificationWrites++;
    return route.fulfill({json:{mode:'off',push:{available:true,publicKey:'AA'},email:{available:false}}});
  });
  await newMember.route('**/api/inbox',route=>route.fulfill({json:[]}));
  await newMember.goto(url);
  await newMember.getByRole('button',{name:'秋山 玲奈で体験'}).click();
  await newMember.getByRole('heading',{name:'会話を選んでください'}).waitFor();
  assert.equal(await newMember.locator('#details').isVisible(),false);
  assert(await newMember.locator('#conversation').evaluate(main=>Math.abs(main.getBoundingClientRect().right-main.parentElement.getBoundingClientRect().right)<1));
  assert.equal(await newMember.locator('#sidebar #official-contact, #sidebar #help').count(),0);
  if (out) await newMember.screenshot({path:out+'/member-empty.png'});
  const footerSettings = newMember.locator('#sidebar footer').getByRole('button',{name:'設定',exact:true});
  await footerSettings.click();
  const settings = newMember.getByRole('dialog',{name:'設定',exact:true});
  await settings.getByRole('button',{name:/プロフィールと通知/}).click();
  const profileSettings = newMember.getByRole('dialog',{name:'プロフィールと設定',exact:true});
  await profileSettings.getByRole('heading',{name:'プロフィール',exact:true}).waitFor();
  await profileSettings.getByRole('radio',{name:/端末で受け取る/}).check();
  const saveNotice=profileSettings.getByRole('button',{name:'通知設定を保存',exact:true});
  await saveNotice.click();
  await newMember.getByText('端末通知を登録できませんでした。ブラウザの通知許可を確認して、もう一度お試しください。',{exact:true}).waitFor();
  assert.equal(notificationWrites,0);
  assert.equal(await saveNotice.isEnabled(),true);
  await profileSettings.getByRole('button',{name:'閉じる',exact:true}).click();
  await footerSettings.click();
  await settings.locator('#support-contact').waitFor();
  if (out) await newMember.screenshot({path:out+'/member-settings.png'});
  await settings.getByRole('button',{name:/使い方/}).click();
  await newMember.getByRole('dialog',{name:'TowaNoteの使い方'}).getByRole('heading',{name:'ダイレクトメッセージ'}).waitFor();
  await newMember.getByRole('button',{name:/設定に戻る/}).click();
  await settings.getByRole('button',{name:/テーマを変更/}).click();
  const theme = newMember.getByRole('dialog',{name:'テーマを変更'});
  assert.equal(await theme.getByRole('button',{name:/モスグリーン/}).getAttribute('aria-pressed'),'true');
  const previousColor=await newMember.locator('.topbar').evaluate(node=>getComputedStyle(node).backgroundColor);
  await theme.getByRole('button',{name:/セージ/}).click();
  assert.equal(await newMember.locator('body').getAttribute('data-theme'),'sage');
  assert.equal(await theme.getByRole('button',{name:/セージ/}).getAttribute('aria-pressed'),'true');
  await theme.getByText('テーマを保存しました。',{exact:true}).waitFor();
  assert.notEqual(await newMember.locator('.topbar').evaluate(node=>getComputedStyle(node).backgroundColor),previousColor);
  assert.equal((await (await newMember.request.get(url+'/api/session')).json()).appearance.theme,'sage');
  await newMember.reload();
  await newMember.getByRole('heading',{name:'会話を選んでください'}).waitFor();
  assert.equal(await newMember.locator('body').getAttribute('data-theme'),'sage');
  await footerSettings.click();
  await settings.getByRole('button',{name:/全体の壁紙とメッセージ色/}).click();
  const wallpaper=newMember.getByRole('dialog',{name:'全体の壁紙とメッセージ色'});
  await wallpaper.getByLabel('壁紙',{exact:true}).selectOption('moss-garden');
  await wallpaper.getByLabel('メッセージ色',{exact:true}).selectOption('rose');
  await wallpaper.getByRole('button',{name:'見た目を保存'}).click();
  await wallpaper.getByText('見た目を保存しました。').waitFor();
  assert.equal(await newMember.locator('#conversation').getAttribute('data-chat-color'),'rose');
  assert.match(await newMember.locator('#timeline').evaluate(node=>getComputedStyle(node).backgroundImage),/moss-garden\.webp/);
  await newMember.close();
  console.log('Member UI: no empty right column, settings navigation, failed Push registration and theme persistence passed.');

  async function appleNotificationSettings({userAgent,platform,touchPoints,installed,mode='push'}) {
    const context=await browser.newContext({userAgent,viewport:{width:390,height:844},hasTouch:true});
    await context.addInitScript(({platform,touchPoints,installed})=>{
      Object.defineProperty(navigator,'platform',{value:platform,configurable:true});
      Object.defineProperty(navigator,'maxTouchPoints',{value:touchPoints,configurable:true});
      Object.defineProperty(navigator,'standalone',{value:installed,configurable:true});
    },{platform,touchPoints,installed});
    const page=await context.newPage();
    let writes=0;
    await page.route('**/api/notifications',route=>{
      if (route.request().method()!=='GET') writes++;
      return route.fulfill({json:{mode,push:{available:true,subscribed:true,publicKey:'AA'},
        email:{available:true,verified:true}}});
    });
    await page.goto(url);
    await page.getByRole('button',{name:'秋山 玲奈で体験',exact:true}).click();
    await page.locator('#account').click();
    const dialog=page.getByRole('dialog',{name:'プロフィールと設定',exact:true});
    await dialog.getByRole('heading',{name:'新着メッセージの通知',exact:true}).waitFor();
    return {context,page,dialog,writes:()=>writes};
  }

  const iPhoneUserAgent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';
  const iPhoneBrowser=await appleNotificationSettings({
    userAgent:iPhoneUserAgent,platform:'iPhone',touchPoints:5,installed:false
  });
  const iPhonePush=iPhoneBrowser.dialog.getByRole('radio',{name:/端末で受け取る/});
  assert.equal(await iPhonePush.isChecked(),true);
  assert.equal(await iPhonePush.isDisabled(),true);
  assert.equal(await iPhoneBrowser.dialog.getByRole('button',{name:'通知設定を保存',exact:true}).isDisabled(),true);
  assert.equal(await iPhoneBrowser.dialog.getByRole('button',{name:'テスト通知を送る',exact:true}).isVisible(),false);
  assert.equal(await iPhoneBrowser.dialog.getByRole('radio',{name:/メールで受け取る/}).isEnabled(),true);
  assert.equal(await iPhoneBrowser.dialog.getByRole('radio',{name:/通知しない/}).isEnabled(),true);
  assert.equal(iPhoneBrowser.writes(),0);
  await iPhoneBrowser.dialog.getByRole('button',{name:'ホーム画面に追加する手順',exact:true}).click();
  await iPhoneBrowser.page.getByRole('dialog',{name:'ホーム画面に追加',exact:true})
    .getByText(/共有ボタンを押し.*ホーム画面に追加/).waitFor();
  await iPhoneBrowser.context.close();

  const iPadBrowser=await appleNotificationSettings({
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15',
    platform:'MacIntel',touchPoints:5,installed:false
  });
  await iPadBrowser.dialog.getByText(/iPhone・iPadの端末通知は/).waitFor();
  assert.equal(await iPadBrowser.dialog.getByRole('radio',{name:/端末で受け取る/}).isDisabled(),true);
  assert.equal(iPadBrowser.writes(),0);
  await iPadBrowser.context.close();

  const iPhoneInstalled=await appleNotificationSettings({
    userAgent:iPhoneUserAgent,platform:'iPhone',touchPoints:5,installed:true,mode:'off'
  });
  assert.equal(await iPhoneInstalled.dialog.getByRole('radio',{name:/端末で受け取る/}).isEnabled(),true);
  assert.equal(await iPhoneInstalled.dialog.getByText(/iPhone・iPadの端末通知は/).count(),0);
  assert.equal(iPhoneInstalled.writes(),0);
  await iPhoneInstalled.context.close();
  console.log('Apple notifications: iPhone and desktop-mode iPad require Home Screen, preserve preferences and enable installed mode.');

  const onboarding = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const newProfile = {id:'browser-new-member',name:'',avatar:'rabbit',needsProfile:true};
  await onboarding.route('**/api/session',route=>route.fulfill({json:{me:newProfile,poll:true}}));
  await onboarding.route('**/api/profile',route=>{
    if (route.request().method()==='PATCH') Object.assign(newProfile,route.request().postDataJSON(),{needsProfile:false});
    return route.fulfill({json:newProfile});
  });
  await onboarding.route('**/api/inbox',route=>route.fulfill({json:[]}));
  await onboarding.goto(url);
  await onboarding.getByLabel('ニックネーム',{exact:true}).fill('はじめまして');
  await onboarding.getByRole('button',{name:'アバターを選ぶ',exact:true}).tap();
  const firstAvatar = onboarding.getByRole('dialog',{name:'アバターを選ぶ',exact:true});
  assert.equal(await firstAvatar.locator('.avatar-choice').count(),30);
  assert(await firstAvatar.evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth));
  await firstAvatar.getByRole('button',{name:'アライグマ',exact:true}).tap();
  await onboarding.getByRole('button',{name:'この名前ではじめる'}).tap();
  await onboarding.getByRole('heading',{name:'会話を選んでください'}).waitFor();
  assert.equal(newProfile.avatar,'raccoon');
  await onboarding.close();
  console.log('Mobile onboarding: avatar modal, final row selection and registration passed.');

  async function as(name, options={}) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.on('pageerror',error=>issues.push(error.message));
    await page.goto(url);
    if (out && !options.isMobile && name==='秋山 玲奈') await page.screenshot({path:out+'/login.png'});
    await page.getByRole('button',{name:name+'で体験'}).click();
    await page.locator('#conversation-head h1').getByText('全社連絡',{exact:true}).waitFor();
    await page.getByRole('article').filter({hasText:'全体ミーティング'}).first().waitFor();
    return page;
  }

  async function assertMessageActionsLayout(page, message, side) {
    const id = await message.getAttribute('id');
    assert(id);
    const observed = await page.waitForFunction(({id, side}) => {
      const article = document.getElementById(id);
      if (!article) return null;
      const header = article.querySelector('header').getBoundingClientRect();
      const bubble = article.querySelector('.message-bubble').getBoundingClientRect();
      const buttons = article.querySelector('.message-actions');
      const actions = buttons.getBoundingClientRect();
      const row = article.getBoundingClientRect();
      if (!row.width || !bubble.height) return null;
      const visible = getComputedStyle(buttons).opacity === '1';
      if (!visible && !article.matches(':hover,:focus-within')) return null;
      return {
        visible,
        clearOfHeader: actions.top >= header.bottom - 1,
        besideBubble: side === 'right' ? actions.left >= bubble.right + 4 : actions.right <= bubble.left - 4,
        insideMessage: actions.left >= row.left - 1 && actions.right <= row.right + 1
      };
    }, {id,side}, {timeout:6000});
    const layout = await observed.jsonValue();
    assert.deepEqual(layout,{visible:true,clearOfHeader:true,besideBubble:true,insideMessage:true});
  }

  const compact = await as('秋山 玲奈',{viewport:{width:894,height:760}});
  const compactDetails = compact.locator('#details');
  const compactSidebar = compact.locator('#sidebar');
  assert.equal(await compactDetails.isVisible(),false);
  assert.equal(await compactSidebar.isVisible(),false);
  assert.equal(await compact.locator('#conversation').getAttribute('data-conversation-kind'),'room');
  await compact.waitForFunction(() => {
    const bounds = document.querySelector('.message:not(.own) .message-bubble')?.getBoundingClientRect();
    return bounds && bounds.width > 0 && bounds.height > 0 && bounds.x < 150;
  });
  const hovered = compact.locator('.message:not(.own)').filter({hasText:'デザイン側の確認事項は'}).first();
  await hovered.locator('.message-bubble').hover();
  await assertMessageActionsLayout(compact,hovered,'right');
  if (out) await compact.screenshot({path:out+'/member-message-hover.png'});
  await hovered.getByRole('button',{name:'その他の操作',exact:true}).click();
  await compact.getByRole('dialog',{name:'メッセージのメニュー'}).getByRole('button',{name:'閉じる',exact:true}).click();
  await compact.locator('.detail-trigger').click();
  await compactDetails.getByRole('button',{name:'お気に入りに追加'}).waitFor();
  await compactDetails.getByRole('button',{name:'通知をミュート'}).waitFor();
  const compactComposer = compact.getByRole('textbox',{name:'メッセージ',exact:true});
  await compactComposer.fill('グループでの送信を確認');
  await compact.getByRole('button',{name:'送信',exact:true}).click();
  await compact.waitForFunction(text => {
    const bubble = [...document.querySelectorAll('.message.own .message-bubble')]
      .find(node=>node.textContent.trim()===text);
    const bounds = bubble?.getBoundingClientRect();
    return bounds && bounds.width > 0 && bounds.height > 0 && bounds.right > 730;
  },'グループでの送信を確認');
  await compactDetails.getByRole('button',{name:'サイドパネルを閉じる',exact:true}).click();
  await compactDetails.waitFor({state:'hidden'});
  const ownMessage = compact.locator('.message.own').filter({hasText:'グループでの送信を確認'});
  await ownMessage.locator('.message-bubble').hover();
  await assertMessageActionsLayout(compact,ownMessage,'left');
  await compact.locator('#show-nav').click();
  await compactSidebar.waitFor();
  assert.equal(await compactDetails.isVisible(),false);
  await compact.locator('#start-dm').click();
  await compact.getByRole('dialog').getByRole('searchbox').fill('田中');
  await compact.getByRole('dialog').getByRole('button',{name:'田中 直樹',exact:true}).click();
  await compact.getByRole('heading',{name:'田中 直樹',level:1}).waitFor();
  assert.equal(await compact.locator('#conversation').getAttribute('data-conversation-kind'),'dm');
  assert.equal(await compactSidebar.getAttribute('inert'),'');
  await compactSidebar.waitFor({state:'hidden'});
  await compactComposer.fill('1対1での送信を確認');
  await compact.getByRole('button',{name:'送信',exact:true}).click();
  await compact.locator('.message.own .message-bubble').getByText('1対1での送信を確認',{exact:true}).waitFor();
  if (out) await compact.screenshot({path:out+'/member-direct.png'});
  const operatorInMemberContext = await compact.context().newPage();
  await operatorInMemberContext.goto(url+'/manage');
  await operatorInMemberContext.locator('#auth').waitFor();
  assert.equal(await operatorInMemberContext.locator('#console').isVisible(),false);
  assert.equal(await operatorInMemberContext.locator('#invite-registration').isVisible(),false);
  const unauthorized = await compact.request.get(url+'/api/manage/accounts');
  assert.equal(unauthorized.status(),401);
  await compact.context().close();
  console.log('Member at 894px: bubbles, details without blocking send, direct chat and separate operator login passed.');

  const mobile = await as('秋山 玲奈',{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  await mobile.locator('#show-nav').tap();
  await mobile.locator('#workspace-settings').tap();
  await mobile.getByRole('dialog',{name:'設定',exact:true}).getByRole('button',{name:/使い方/}).waitFor();
  await mobile.getByRole('dialog',{name:'設定',exact:true}).getByRole('button',{name:'閉じる'}).tap();
  await mobile.locator('#show-nav').tap();
  const lead = mobile.getByRole('article').filter({hasText:'全体ミーティング'}).first();
  await assertMessageActionsLayout(mobile,lead,'right');
  await lead.getByRole('button',{name:'その他の操作',exact:true}).tap();
  await mobile.getByRole('dialog',{name:'メッセージのメニュー'}).getByRole('button',{name:'閉じる',exact:true}).tap();
  await lead.dispatchEvent('pointerdown',{pointerType:'touch'});
  await mobile.getByRole('dialog',{name:'メッセージのメニュー'}).getByRole('button',{name:'返信',exact:true}).tap();
  await mobile.locator('#compose-mode').getByText('田中 直樹 さんに返信',{exact:false}).waitFor();
  await mobile.locator('#compose-mode button').tap();
  await mobile.locator('#show-nav').tap();
  await mobile.locator('#explore').tap();
  await mobile.getByRole('searchbox').fill('改善アイデア');
  await mobile.getByRole('button',{name:'改善アイデアを選んで参加する'}).tap();
  await mobile.getByRole('heading',{name:'改善アイデア',exact:true,level:1}).waitFor();
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if (out) await mobile.screenshot({path:out+'/mobile.png'});
  console.log('Mobile: long press reply, drawer, discovery and room join passed.');

  const desktop = await as('秋山 玲奈',{viewport:{width:1440,height:900}});
  await desktop.locator('#account').click();
  const profile = desktop.getByRole('dialog',{name:'プロフィールと設定'});
  const avatarTrigger = profile.getByRole('button',{name:'アバターを選ぶ',exact:true});
  const chooser = desktop.getByRole('dialog',{name:'アバターを選ぶ',exact:true});
  assert.equal(await chooser.isVisible(),false);
  await avatarTrigger.click();
  await chooser.getByRole('heading',{name:'十二支',exact:true}).waitFor();
  assert.equal(await chooser.locator('.avatar-choice').count(),30);
  assert.equal(await chooser.locator('.animal-avatar').count(),30);
  assert.equal((await desktop.request.get(url+'/icons/animal-avatars.webp')).headers()['content-type'],'image/webp');
  if (out) await desktop.screenshot({path:out+'/member-avatars.png'});
  await desktop.keyboard.press('Escape');
  await chooser.waitFor({state:'hidden'});
  assert.equal(await avatarTrigger.evaluate(button=>button===document.activeElement),true);
  await avatarTrigger.click();
  await chooser.getByRole('button',{name:'カピバラ',exact:true}).click();
  await profile.locator('.avatar-current').getByText('カピバラ',{exact:true}).waitFor();
  await profile.getByRole('button',{name:'プロフィールを保存'}).click();
  await desktop.getByText('プロフィールを保存しました。',{exact:true}).waitFor();
  await profile.getByRole('button',{name:'閉じる'}).click();
  await desktop.reload();
  await desktop.locator('#account .animal-avatar[data-col="4"][data-row="3"]').waitFor();
  await desktop.locator('#account').click();
  const fileInput = profile.locator('.avatar-field input[type="file"]');
  await fileInput.setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('broken')});
  await profile.getByText('画像を読み込めませんでした。別の画像を選んでください。',{exact:true}).waitFor();
  const imageData = await desktop.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 160;
    const context = canvas.getContext('2d');
    context.fillStyle = '#4570a0';
    context.fillRect(0,0,256,160);
    context.fillStyle = '#ffffff';
    context.fillRect(80,32,96,96);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const photoFile = desktop.waitForEvent('filechooser');
  await profile.getByRole('button',{name:'画像をアップロード'}).click();
  await (await photoFile).setFiles({name:'avatar.png',mimeType:'image/png',buffer:Buffer.from(imageData,'base64')});
  await profile.locator('.profile-preview img[src^="data:image/png"]').waitFor();
  await profile.getByRole('button',{name:'プロフィールを保存'}).click();
  await desktop.getByText('プロフィールを保存しました。',{exact:true}).waitFor();
  await desktop.reload();
  const savedPhoto = desktop.locator('#account .photo-avatar img');
  await savedPhoto.waitFor();
  await desktop.waitForFunction(() => document.querySelector('#account .photo-avatar img')?.naturalWidth === 128);
  const savedPhotoUrl = await savedPhoto.getAttribute('src');
  assert.match(savedPhotoUrl,/\/api\/avatars\/custom-[0-9a-f]{32}$/);
  await desktop.locator('#account').click();
  await avatarTrigger.click();
  await chooser.getByRole('button',{name:'カピバラ',exact:true}).click();
  await profile.getByRole('button',{name:'プロフィールを保存'}).click();
  await desktop.locator('#account .animal-avatar[data-col="4"][data-row="3"]').waitFor();
  assert.equal((await desktop.request.get(url+savedPhotoUrl)).status(),404);
  await profile.getByRole('button',{name:'閉じる'}).click();
  console.log('Avatars: animal selection, image upload and preview, saved image and removal passed.');
  await desktop.locator('#show-nav').click();
  await desktop.locator('#sidebar').waitFor({state:'hidden'});
  await desktop.locator('#show-nav').click();
  await desktop.locator('#sidebar').waitFor();
  const details = desktop.locator('#details');
  if (!(await details.isVisible())) await desktop.locator('.detail-trigger').click();
  await details.getByRole('tab',{name:'ノート'}).click();
  const note = details.locator('.note-editor');
  await note.waitFor();
  await note.fill('自分だけの検証メモ');
  await details.getByRole('button',{name:'ノートを保存'}).click();
  await desktop.getByText('ノートを保存しました。',{exact:true}).waitFor();
  await details.getByRole('tab',{name:'タスク'}).click();
  const recipient = await as('田中 直樹',{viewport:{width:1200,height:800}});
  const observer = recipient.locator('#details');
  if (!(await observer.isVisible())) await recipient.locator('.detail-trigger').click();
  await observer.getByRole('tab',{name:'タスク'}).click();
  const observerDraft = observer.getByRole('textbox',{name:'新しいタスク'});
  await observerDraft.fill('入力途中のタスク');
  const title = details.getByRole('textbox',{name:'新しいタスク'});
  await title.fill('作業の確認');
  await desktop.route('**/tasks',route=>route.fulfill({status:503,json:{error:'タスクを保存できませんでした。'}}),{times:1});
  await title.press('Enter');
  await desktop.getByText('タスクを保存できませんでした。',{exact:true}).waitFor();
  assert.equal(await title.inputValue(),'作業の確認');
  await title.press('Enter');
  await details.getByText('作業の確認',{exact:true}).waitFor();
  const observation = observer.getByRole('checkbox',{name:'作業の確認'});
  await observation.waitFor();
  await details.getByRole('checkbox',{name:'作業の確認'}).check();
  await observation.and(observer.locator(':checked')).waitFor();
  assert.equal(await observerDraft.inputValue(),'入力途中のタスク');
  assert.equal(await observerDraft.evaluate(input=>document.activeElement===input),true);
  await details.getByRole('tab',{name:'作品'}).click();
  const sample = details.getByRole('link',{name:/サンプル記事の購読を体験/});
  await sample.waitFor();
  await desktop.bringToFront();
  const articleEndpoint=url+'/api/rooms/general/articles';
  const oldListReady=Promise.withResolvers();
  const releaseOldList=Promise.withResolvers();
  await desktop.route(articleEndpoint,async route=>{
    const previousList=await route.fetch();
    oldListReady.resolve();
    await releaseOldList.promise;
    await route.fulfill({response:previousList});
  },{times:1});
  await details.getByRole('tab',{name:'概要',exact:true}).click();
  await details.getByRole('tab',{name:'作品',exact:true}).click();
  await oldListReady.promise;
  const articleDraft=details.getByRole('textbox',{name:'作品タイトル',exact:true});
  await articleDraft.fill('手元に残す入力途中の作品名');
  let article;
  try {
    const refresh=Promise.all(['members','pins','messages'].map(resource=>
      desktop.waitForResponse(response=>new URL(response.url()).pathname==='/api/rooms/general/'+resource)));
    const articleWrite=await desktop.request.post(articleEndpoint,{
      headers:{Origin:url},data:{title:'別の端末で登録した試験作品',url:'https://codoc.jp/sites/towanote-test/posts/member-fixture'}
    });
    assert.equal(articleWrite.status(),201);
    ({article}=await articleWrite.json());
    await refresh;
    await desktop.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  } finally {
    releaseOldList.resolve();
  }
  const publishedWork=details.getByRole('link',{name:/別の端末で登録した試験作品/});
  await publishedWork.waitFor();
  assert.equal(await articleDraft.inputValue(),'手元に残す入力途中の作品名');
  assert.equal(await articleDraft.evaluate(input=>document.activeElement===input),true);
  const removeWork=await desktop.request.patch(articleEndpoint+'/'+article.id,{headers:{Origin:url},data:{remove:true}});
  assert.equal(removeWork.status(),200);
  await sample.waitFor();
  assert.equal(await publishedWork.count(),0);
  await details.getByText('作品ページへ進む流れを試せます。サンプルでは購入や購読登録は行われません。',{exact:true}).waitFor();
  assert.equal(new URL(await sample.getAttribute('href'),url).pathname,'/demo-article');
  await details.getByText(/体験用・決済なし/).waitFor();
  const articleOpened=desktop.waitForEvent('popup');
  await sample.click();
  const articlePage=await articleOpened;
  await articlePage.getByRole('heading',{name:'作品を購読する流れ',exact:true}).waitFor();
  await articlePage.getByText('サンプルの続きを読む',{exact:true}).click();
  await articlePage.getByText(/朝の商店街はまだ静かでした/).waitFor();
  assert.equal(await articlePage.evaluate(()=>window.opener===null),true);
  await articlePage.close();
  if (out) await desktop.screenshot({path:out+'/desktop.png'});
  console.log('Desktop: independent sidebar, note, task and isolated purchase-preview page passed.');
  const field=desktop.getByRole('textbox',{name:'メッセージ',exact:true});
  await field.fill('再起動後も残る確認用の下書き');
  await desktop.reload();
  await desktop.getByRole('heading',{name:'全社連絡',level:1}).waitFor();
  assert.equal(await field.inputValue(),'再起動後も残る確認用の下書き');
  await field.fill('');
  await desktop.keyboard.press('Control+k');
  await desktop.getByRole('searchbox',{name:'検索キーワード'}).fill('全体ミーティング');
  await desktop.getByRole('dialog').getByRole('button',{name:/おはようございます。今週の全体ミーティング/}).click();
  await desktop.locator('.message.highlight').waitFor();
  await desktop.locator('#latest').click();
  await desktop.locator('#start-dm').click();
  await desktop.getByRole('dialog').getByRole('searchbox').fill('田中');
  await desktop.getByRole('dialog').getByRole('button',{name:'田中 直樹',exact:true}).click();
  await desktop.getByRole('heading',{name:'田中 直樹',level:1}).waitFor();
  await desktop.locator('#attachment-input').setInputFiles({name:'確認.txt',mimeType:'text/plain',buffer:Buffer.from('添付の操作確認')});
  await desktop.locator('#upload-preview').getByText('確認.txt',{exact:true}).waitFor();
  await field.fill('通知に本文を含めない個別メッセージ');
  await desktop.getByRole('button',{name:'送信',exact:true}).click();
  const sent = desktop.getByRole('article').filter({hasText:'通知に本文を含めない個別メッセージ'});
  await sent.getByText('確認.txt',{exact:true}).waitFor();
  await recipient.locator('#dm-list').getByRole('button',{name:/秋山 玲奈/}).click();
  await recipient.getByRole('article').filter({hasText:'通知に本文を含めない個別メッセージ'}).waitFor();
  assert.deepEqual(issues,[]);
  console.log('History: drafts, keyboard search, DM, attachment upload and receiver passed.');
  const manifest=await desktop.request.get(url+'/manifest.webmanifest');
  assert.equal(manifest.status(),200);
  assert.equal((await manifest.json()).display,'standalone');
  assert.equal(await desktop.evaluate(async()=>!!(await navigator.serviceWorker.ready)),true);
  assert.equal((await desktop.request.get(url+'/favicon.ico')).status(),200);
  console.log('PWA: manifest and activated service worker passed.');

  const inviteOwner=await as('秋山 玲奈',{viewport:{width:1100,height:780}});
  await inviteOwner.locator('#create-room').click();
  const create=inviteOwner.getByRole('dialog',{name:'グループチャットを作成'});
  await create.locator('#room-name').fill('招待リンクの確認室');
  await create.getByLabel('参加方法').selectOption('password');
  await create.locator('#room-password').fill('browser-room-password');
  await create.getByRole('button',{name:'グループを作成'}).click();
  await inviteOwner.getByRole('heading',{name:'招待リンクの確認室',level:1}).waitFor();
  const inviteDetails=inviteOwner.locator('#details');
  if (!(await inviteDetails.isVisible())) await inviteOwner.locator('.detail-trigger').click();
  await inviteDetails.getByRole('button',{name:'招待URLと参加設定'}).click();
  const invitation=inviteOwner.getByRole('dialog',{name:'招待URLと参加設定'});
  const qr=invitation.getByRole('img',{name:'このグループの招待QRコード'});
  await qr.waitFor();
  await qr.evaluate(image=>new Promise((resolve,reject)=>{
    if (image.complete && image.naturalWidth) resolve();
    else { image.addEventListener('load',resolve,{once:true}); image.addEventListener('error',reject,{once:true}); }
  }));
  const inviteUrl=await invitation.getByLabel('招待URL').inputValue();
  const invitee=await as('佐藤 美咲',{viewport:{width:1000,height:760}});
  await invitee.goto(inviteUrl);
  const join=invitee.getByRole('dialog',{name:'グループに参加'});
  await join.getByLabel('ルームのパスワード').fill('browser-room-password');
  await join.getByRole('button',{name:'参加する'}).click();
  await invitee.getByRole('heading',{name:'招待リンクの確認室',level:1}).waitFor();
  console.log('Invites: private room URL, local QR and password join passed.');

  const managerContext = await browser.newContext({viewport:{width:1280,height:800}});
  const manager = await managerContext.newPage();
  manager.on('pageerror',error=>issues.push(error.message));
  await manager.goto(url+'/manage');
  const adminName = manager.getByLabel('ユーザー名',{exact:true});
  const adminPassword = manager.getByLabel('パスワード',{exact:true});
  await adminName.fill('admin');
  assert.equal(await manager.getByRole('link',{name:'テスト用ログインはこちら'}).count(),0);
  await adminPassword.fill('incorrect');
  await manager.getByRole('button',{name:'ログイン',exact:true}).click();
  await manager.getByRole('alert').getByText('ユーザー名またはパスワードを確認してください。',{exact:true}).waitFor();
  await adminPassword.fill('0000');
  await manager.getByRole('button',{name:'ログイン',exact:true}).click();
  const accountList = manager.locator('#account-list');
  await accountList.waitFor();
  const memberSession = await manager.request.get(url+'/api/session');
  assert.equal((await memberSession.json()).me,null);
  const firstAccount = accountList.getByRole('button',{name:/TowaNote 公式/});
  await firstAccount.click();
  await manager.locator('#account-name').getByText('TowaNote 公式',{exact:true}).waitFor();
  await manager.locator('#new-group').click();
  const adminDialog=manager.getByRole('dialog');
  await adminDialog.getByLabel('グループ名').fill('運営限定テスト');
  await adminDialog.getByRole('radio',{name:/パスワード付き/}).check();
  await adminDialog.getByLabel('参加パスワード').fill('chrome-invite-fixture');
  await adminDialog.getByRole('button',{name:'作成',exact:true}).click();
  await manager.locator('#content').getByText('運営限定テスト',{exact:true}).waitFor();
  await accountList.getByRole('button',{name:/作品案内デスク/}).click();
  await manager.locator('#account-name').getByText('作品案内デスク',{exact:true}).waitFor();
  await manager.locator('#content').getByText('運営限定テスト',{exact:true}).waitFor({state:'hidden'});
  await firstAccount.click();
  const operatorGroup = manager.locator('#content .item-card').filter({hasText:'運営限定テスト'});
  await operatorGroup.getByText('運営限定テスト',{exact:true}).waitFor();
  await operatorGroup.getByRole('button',{name:'招待',exact:true}).click();
  const operatorInvite = manager.getByRole('dialog',{name:'運営限定テスト',exact:true});
  const operatorInviteUrl = await operatorInvite.locator('input[type="url"]').inputValue();
  await manager.locator('#dialog-close').click();
  await desktop.goto(operatorInviteUrl);
  const operatorGroupJoin = desktop.getByRole('dialog',{name:'グループに参加'});
  await operatorGroupJoin.getByLabel('ルームのパスワード').fill('chrome-invite-fixture');
  await operatorGroupJoin.getByRole('button',{name:'参加する'}).click();
  await desktop.getByRole('heading',{name:'運営限定テスト',level:1}).waitFor();
  await operatorGroup.getByRole('button',{name:'会話を開く',exact:true}).click();
  const groupReply = manager.getByRole('textbox',{name:'返信メッセージ'});
  await groupReply.fill('運営からグループ参加者への返信');
  await field.fill('利用者から運営グループへの確認メッセージ');
  await desktop.getByRole('button',{name:'送信',exact:true}).click();
  await desktop.getByRole('article').filter({hasText:'利用者から運営グループへの確認メッセージ'}).waitFor();
  await manager.bringToFront();
  await manager.getByText('利用者から運営グループへの確認メッセージ',{exact:true}).waitFor();
  assert.equal(await groupReply.inputValue(),'運営からグループ参加者への返信');
  await manager.getByRole('button',{name:'送信',exact:true}).click();
  await desktop.getByRole('article').filter({hasText:'運営からグループ参加者への返信'}).waitFor();
  await desktop.locator('#workspace-settings').click();
  await desktop.locator('#official-contact').click();
  await desktop.getByRole('dialog').getByRole('button',{name:'TowaNote 公式',exact:true}).click();
  await desktop.getByRole('heading',{name:'TowaNote 公式',level:1}).waitFor();
  await field.fill('公式窓口へブラウザー試験からお問い合わせ');
  await desktop.getByRole('button',{name:'送信',exact:true}).click();
  await desktop.getByRole('article').filter({hasText:'公式窓口へブラウザー試験からお問い合わせ'}).waitFor();
  await manager.reload();
  await manager.locator('#section-tabs button[data-view="threads"]').click();
  await manager.locator('#content').getByRole('button',{name:/秋山 玲奈/}).click();
  await manager.getByText('公式窓口へブラウザー試験からお問い合わせ',{exact:true}).waitFor();
  await manager.getByRole('textbox',{name:'返信メッセージ'}).fill('運営確認済みの返信');
  await manager.getByRole('button',{name:'送信',exact:true}).click();
  await desktop.getByRole('article').filter({hasText:'運営確認済みの返信'}).waitFor();
  assert.deepEqual(issues,[]);
  console.log('Operations: admin test login, account switch, locked group two-way chat, official inquiry and answer passed.');
} finally {
  await browser?.close();
  await stop();
}
