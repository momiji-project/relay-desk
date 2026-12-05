import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fixture} from './support.mjs';

const remote=process.env.TOWANOTE_TEST_ORIGIN;
const local=remote ? null : await fixture();
const origin=remote || local.url;
const prefix=remote ? '/demo' : '';
const browser=await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const field=(scope,name)=>scope.getByLabel(name,{exact:true});
const heading=(scope,name)=>scope.getByRole('heading',{name,exact:true});
const dialog=page=>page.getByRole('dialog');
const roomName='ブラウザ運用検証グループ';
const writer='秋山 玲奈';
const workUrl=origin+prefix;
const message=page=>page.locator('#composer-text');
const testerUrl='https://example.test/work';
const profileWebsite='https://example.test/official';
const profileDescription='TowaNoteの公式サポート窓口です。';

async function enter(page,name=writer) {
  await page.goto(workUrl);
  await button(page,name+'で体験').click();
  await page.locator('#desk').waitFor();
  await message(page).waitFor();
}
async function sendMember(page,text) {
  await message(page).fill(text);
  await button(page,'送信').click();
}
async function sendOperator(page,text) {
  await field(page,'返信メッセージ').fill(text);
  await button(page,'送信').click();
  await page.getByRole('article').getByText(text,{exact:true}).waitFor();
}
async function openProfile(page) {
  await page.locator('#account').click();
  await heading(dialog(page),'プロフィール').waitFor();
}

try {
  const desktop=await browser.newContext({viewport:{width:1320,height:860}});
  const manager=await desktop.newPage();
  await manager.goto(workUrl+'/manage');
  await field(manager,'ユーザー名').fill('admin');
  await manager.locator('#auth-form').getByLabel('パスワード',{exact:true}).fill('0000');
  await button(manager,'ログイン').click();
  await manager.locator('#account-list').getByRole('button',{name:/TowaNote 公式/}).click();
  await button(manager,'公開プロフィール').click();
  await field(manager,'紹介文').fill(profileDescription);
  await field(manager,'公式サイト').fill(profileWebsite);
  await manager.getByRole('region',{name:'利用者側の表示プレビュー'}).getByText(profileDescription).waitFor();
  await button(manager,'公開プロフィールを保存').click();
  await manager.getByRole('form',{name:'利用者に表示するプロフィール'}).getByText('公開プロフィールを保存しました。',{exact:true}).waitFor();
  await manager.locator('[data-view=groups]').click();
  await button(manager,'グループを作成').click();
  await field(dialog(manager),'グループ名').fill(roomName);
  await dialog(manager).getByRole('radio',{name:/パスワード付き/}).check();
  await field(dialog(manager),'参加パスワード').fill('browser-fixture-only');
  await button(dialog(manager),'作成').click();
  const group=manager.locator('.item-card').filter({hasText:roomName});
  await button(group,'招待').click();
  const invite=await dialog(manager).locator('input[type=url]').inputValue();
  await button(dialog(manager),'閉じる').click();

  const member=await desktop.newPage();
  await enter(member);
  await member.goto(invite);
  await field(dialog(member),'ルームのパスワード').fill('browser-fixture-only');
  await button(dialog(member),'参加する').click();
  await heading(member,roomName).waitFor();
  const header=member.locator('#conversation-head');
  await header.locator('.conversation-title-line').getByText('グループ',{exact:true}).waitFor();
  assert.equal(await header.locator('.room-symbol svg').count(),1);
  await button(header,'TowaNote 公式の公式プロフィール').click();
  const profileLink=dialog(member).getByRole('link',{name:'公式サイトを開く'});
  await profileLink.waitFor();
  assert.equal(await profileLink.getAttribute('href'),profileWebsite);
  await dialog(member).getByText(profileDescription,{exact:true}).waitFor();
  await button(dialog(member),'閉じる').click();
  await openProfile(member);
  await dialog(member).getByRole('checkbox',{name:/既読を共有する/}).check();
  await button(dialog(member),'プロフィールを保存').click();
  await member.getByText('プロフィールを保存しました。',{exact:true}).waitFor();
  await button(dialog(member),'閉じる').click();

  await button(group,'会話を開く').click();
  await field(manager,'会話の重要度').selectOption('5');
  await button(manager,'会話設定を保存').click();
  await manager.getByText('会話設定を保存しました。',{exact:true}).waitFor();

  await message(member).fill('前・後');
  await message(member).evaluate(node=>node.setSelectionRange(1,2));
  await button(member,'絵文字を挿入').click();
  const emoji=member.getByRole('dialog',{name:'絵文字を挿入'});
  assert.equal(await emoji.locator('.towa-emoji-choice').count(),140);
  await field(emoji,'絵文字を検索').fill('おめでとう');
  await button(emoji,'拍手').click();
  assert.equal(await message(member).inputValue(),'前👏後');
  await button(member,'送信').click();
  const original=manager.getByRole('article').filter({hasText:'前👏後'});
  await button(original,'引用して返信').click();
  await manager.getByText(writer+' さんに返信',{exact:true}).waitFor();
  await field(manager,'返信メッセージ').fill('引用付き Business 返信');
  await button(manager,'絵文字を挿入').click();
  await field(dialog(manager),'絵文字を検索').fill('にっこり笑顔');
  await button(dialog(manager),'にっこり笑顔').click();
  assert.equal(await field(manager,'返信メッセージ').inputValue(),'引用付き Business 返信😀');
  await button(manager,'送信').click();
  const response=member.getByRole('article').filter({hasText:'引用付き Business 返信😀'});
  await response.getByText('前👏後',{exact:true}).waitFor();
  await response.getByRole('button',{name:writer+'さんの返信元へ移動'}).click();
  await member.locator('article.highlight').getByText('前👏後',{exact:true}).waitFor();
  await response.click({button:'right'});
  await button(dialog(member),'返信').click();
  await sendMember(member,'利用者からの引用付き返信');
  const memberReply=manager.getByRole('article').filter({hasText:'利用者からの引用付き返信'});
  await memberReply.getByRole('button',{name:'TowaNote 公式さんの返信元へ移動'}).click();
  await manager.locator('.message.highlighted').getByText('引用付き Business 返信😀',{exact:true}).waitFor();

  await sendOperator(manager,testerUrl);
  await member.locator('.chat-article-card').filter({hasText:'example.test'}).waitFor();
  await button(member,'会話の詳細').click();
  await member.getByRole('tab',{name:'共有',exact:true}).click();
  const library=member.getByRole('tabpanel').getByRole('link',{name:/example\.test/});
  await library.waitFor();
  assert.equal(await library.getAttribute('href'),testerUrl);
  assert.equal(await member.getByRole('tab',{name:'共有',exact:true}).evaluate(tab=>document.activeElement===tab),true);
  await button(member,'サイドパネルを閉じる').click();
  await sendOperator(manager,'https://example.test/revised-work');
  await member.locator('.chat-article-card').filter({hasText:'revised-work'}).waitFor();
  await button(member,'会話の詳細').click();
  await member.getByRole('tabpanel').locator('a[href="https://example.test/revised-work"]').waitFor();
  await button(member,'サイドパネルを閉じる').click();
  await sendMember(member,'個別相談に切り替える元のメッセージ');
  await manager.getByRole('article').getByText('個別相談に切り替える元のメッセージ',{exact:true}).waitFor();

  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  if (remote) await mobile.addCookies((await desktop.cookies(origin)).filter(cookie=>cookie.name==='__Host-relay_sandbox'));
  const otherDevice=await mobile.newPage();
  await enter(otherDevice);
  const mobileInbox=await (await otherDevice.request.get(workUrl+'/api/inbox')).json();
  const publicGroup=mobileInbox.find(item=>item.title===roomName);
  assert(publicGroup);
  assert.equal(Object.hasOwn(publicGroup,'priority'),false);
  assert.equal(Object.hasOwn(publicGroup,'status'),false);

  await manager.locator('[data-view=threads]').click();
  await manager.getByText('公式個別対応はありません',{exact:true}).waitFor();
  const article=member.getByRole('article').filter({has:member.locator('.chat-article-card[href="'+testerUrl+'"]')});
  await article.click({button:'right'});
  await button(dialog(member),'非公開で個別相談').click();
  await button(dialog(member),'個別チャットへ').click();
  await heading(member,'TowaNote 公式').waitFor();
  await member.getByText(/引用 · .*example\.test/).waitFor();
  await member.waitForFunction(()=>document.activeElement?.id==='composer-text');
  await header.locator('.conversation-title-line').getByText('DM',{exact:true}).waitFor();
  await button(header,'TowaNote 公式の公式プロフィール').click();
  await dialog(member).getByText(profileDescription,{exact:true}).waitFor();
  await button(dialog(member),'閉じる').click();
  await sendMember(member,'リンクの件を非公開で相談します');
  await member.getByRole('article').filter({hasText:'リンクの件を非公開で相談します'}).getByText(testerUrl,{exact:true}).waitFor();

  await manager.bringToFront();
  await manager.locator('.item-card').filter({hasText:writer}).getByText('未読 1件',{exact:true}).waitFor();
  await manager.locator('[data-view=groups]').click();
  await field(manager,'重要度で絞り込む').selectOption('5');
  await button(group,'会話を開く').click();
  await manager.getByRole('article').filter({hasText:'個別相談に切り替える元のメッセージ'}).getByRole('button',{name:'非公開で個別相談'}).click();
  await button(dialog(manager),'個別チャットへ').click();
  await field(manager,'利用者の対応状況').selectOption('in-progress');
  await field(manager,'会話の重要度').selectOption('4');
  await button(manager,'会話設定を保存').click();
  await sendOperator(manager,'非公開相談の回答です');
  await member.getByRole('article').filter({hasText:'非公開相談の回答です'}).getByText('個別相談に切り替える元のメッセージ',{exact:true}).waitFor();
  await button(manager,'会話内を検索').click();
  await field(dialog(manager),'会話内の検索キーワード').fill('非公開相談の回答');
  await button(dialog(manager),'検索').click();
  await dialog(manager).getByRole('button',{name:/非公開相談の回答/}).click();
  await manager.locator('.message.highlighted').getByText('非公開相談の回答です',{exact:true}).waitFor();
  await manager.locator('[data-view=threads]').click();
  await field(manager,'対応状況で絞り込む').selectOption('in-progress');
  await manager.locator('.item-card').filter({hasText:writer}).getByText('対応中',{exact:true}).waitFor();

  await member.locator('#global-search').click();
  await field(dialog(member),'検索キーワード').fill('非公開相談の回答');
  await dialog(member).getByRole('button',{name:/非公開相談の回答/}).click();
  await member.locator('article.highlight').waitFor();

  await button(manager,'応答設定').click();
  await field(manager,'既読を表示する相手').selectOption('operator-only');
  await button(manager,'既読設定を保存').click();
  await manager.getByText('設定を保存しました。',{exact:true}).waitFor();
  await button(manager,'NGワードを追加').click();
  await field(manager,'NGワード').fill('禁止語の検証');
  await field(manager,'適用先').selectOption('group');
  await button(manager,'NGワード設定を保存').click();
  await manager.getByText('設定を保存しました。',{exact:true}).waitFor();

  const direct=(await (await member.request.get(workUrl+'/api/inbox')).json()).find(item=>item.title==='TowaNote 公式');
  assert(direct);
  assert.equal(direct.memberReceipts,false);
  assert.equal(Object.hasOwn(direct,'status'),false);
  await member.reload();
  await heading(member,'TowaNote 公式').waitFor();
  assert.equal(await button(member,'既読を確認').count(),0);
  await sendMember(member,'禁止語の検証は個別なら送信可能');
  await member.getByRole('article').getByText('禁止語の検証は個別なら送信可能',{exact:true}).waitFor();
  await member.getByRole('button',{name:new RegExp(roomName)}).click();
  await sendMember(member,'禁止語の検証はグループで止める');
  await member.getByText('送信できない表現が含まれています。内容を修正してください。',{exact:true}).waitFor();
  assert.equal(await message(member).inputValue(),'禁止語の検証はグループで止める');

  await member.locator('#workspace-settings').click();
  await member.locator('#device-settings').click();
  const devices=member.locator('.device-row');
  await devices.nth(1).waitFor();
  assert.equal(await devices.count(),2);
  await button(devices.filter({hasNotText:'現在の端末'}),'ログアウト').click();
  await button(dialog(member),'この端末をログアウト').click();
  await heading(dialog(member),'ログイン中の端末').waitFor();
  await devices.first().waitFor();
  assert.equal(await devices.count(),1);
  assert.equal((await (await otherDevice.request.get(workUrl+'/api/session')).json()).me,null);
  assert.equal((await (await member.request.get(workUrl+'/api/session')).json()).me.name,writer);
  await mobile.close();
  console.log('Business workflow: published profile, group and DM badges, search, link library, quote both directions, priority, internal status, read privacy, word scopes and device isolation passed.');
} finally {
  await browser.close();
  await local?.stop();
}
