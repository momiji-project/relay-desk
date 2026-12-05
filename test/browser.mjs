import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { fixture } from './support.mjs';

const stage = process.argv[2] || 'final';
const out = process.env.RELAY_SCREENSHOTS;
const {url,stop} = await fixture();
let browser;
try {
  browser = await chromium.launch({channel:process.env.RELAY_BROWSER || 'chrome'});
  const issues = [];
  async function as(name, options={}) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.on('pageerror',err=>issues.push(err.message));
    await page.goto(url);
    if (out && !options.isMobile && name==='秋山 玲奈') await page.screenshot({path:out+'/login.png'});
    await page.getByRole('button',{name:name+'で体験'}).click();
    await page.locator('#conversation-head h1').waitFor();
    await page.locator('#connection').filter({hasText:'接続済み'}).waitFor({state:options.isMobile?'attached':'visible'});
    return page;
  }
  const mobile = await as('秋山 玲奈',{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const lead = mobile.getByRole('article').filter({hasText:'全体ミーティング'}).first();
  await lead.waitFor();
  if (out) await mobile.screenshot({path:out+'/mobile.png'});
  await lead.getByRole('button',{name:'その他の操作'}).tap();
  const mobileReply = mobile.getByRole('dialog').getByRole('button',{name:'返信',exact:true});
  const mobileSave = mobile.getByRole('dialog').getByRole('button',{name:'メッセージを保存',exact:true});
  if (stage==='persona1-before') {
    assert.equal(await mobileReply.count(),0);
    assert.equal(await mobileSave.count(),0);
    console.log('P1 reproduced: menu lacks reply and save on touch');
  } else {
    await mobileReply.tap();
    await mobile.locator('#compose-mode').getByText('田中 直樹 さんに返信',{exact:false}).waitFor();
    await mobile.locator('#compose-mode button').tap();
    await lead.getByRole('button',{name:'その他の操作'}).tap();
    await mobileSave.tap();
    await mobile.getByText('メッセージを保存しました。',{exact:true}).waitFor();
    await mobile.getByRole('button',{name:'会話一覧',exact:true}).tap();
    await mobile.getByRole('button',{name:'公開ルームを探す',exact:true}).tap();
    await mobile.getByRole('searchbox').fill('改善アイデア');
    await mobile.getByRole('button',{name:'改善アイデアを選んで参加する'}).tap();
    await mobile.getByRole('heading',{name:'改善アイデア',exact:true,level:1}).waitFor();
    assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    console.log('P1 passed: touch reply, save, and join');
  }
  if (stage.startsWith('persona1')) {
    assert.deepEqual(issues,[]);
  } else {
    const desktop = await as('秋山 玲奈',{viewport:{width:1440,height:900}});
    const receiver = await as('田中 直樹',{viewport:{width:1200,height:800}});
    await desktop.getByRole('article').filter({hasText:'全体ミーティング'}).first().waitFor();
    if(out) await desktop.screenshot({path:out+'/desktop.png'});
    const field = desktop.getByRole('textbox',{name:'メッセージ',exact:true});
    const replyBody = '議事メモの下書き';
    const initial = desktop.locator('#conversation-head h1');
    await field.fill(replyBody);
    await desktop.reload();
    await initial.getByText('全社連絡',{exact:true}).waitFor();
    if (stage==='persona2-before') {
      assert.equal(await field.inputValue(),'');
      console.log('P2 reproduced: composing draft disappears on reload');
    } else {
      assert.equal(await field.inputValue(),replyBody);
      await field.fill('');
      await desktop.keyboard.press('Control+k');
      await desktop.getByRole('searchbox',{name:'検索キーワード'}).fill('全体ミーティング');
      await desktop.getByRole('dialog').getByRole('button',{name:/おはようございます。今週の全体ミーティング/}).click();
      await desktop.locator('.message.highlight').waitFor();
      await desktop.locator('#latest').click();
      await desktop.getByRole('button',{name:'ダイレクトメッセージを開始'}).click();
      await desktop.getByRole('searchbox').fill('田中');
      await desktop.getByRole('dialog').getByRole('button',{name:'田中 直樹',exact:true}).click();
      await initial.getByText('田中 直樹',{exact:true}).waitFor();
      await field.fill('個別のご相談です。');
      await field.press('Shift+Enter');
      await field.type('明日の午後はいかがですか？');
      await field.press('Enter');
      await desktop.getByText('明日の午後はいかがですか？',{exact:false}).last().waitFor();
      await receiver.getByRole('button',{name:/秋山 玲奈/}).first().click();
      const received = receiver.getByRole('article').filter({hasText:'明日の午後はいかがですか？'});
      await received.waitFor();
      await receiver.getByRole('textbox',{name:'メッセージ',exact:true}).fill('ありがとうございます。調整できます。');
      await receiver.getByRole('button',{name:'送信',exact:true}).click();
      await desktop.getByRole('article').filter({hasText:'ありがとうございます。調整できます。'}).waitFor();
      await desktop.reload();
      await desktop.getByRole('article').filter({hasText:'ありがとうございます。調整できます。'}).waitFor();
      assert.equal(await field.inputValue(),'');
      await mobile.getByRole('button',{name:'会話一覧',exact:true}).tap();
      await mobile.getByRole('button',{name:'保存済みメッセージ',exact:true}).tap();
      await mobile.getByRole('dialog').getByRole('button',{name:/全体ミーティング/}).tap();
      await mobile.locator('.message.highlight').waitFor();
      console.log('P2 passed: draft recovery, keyboard search, multiline, real-time DM, saved message navigation');
      const exact = '通信中断後に再送する業務メモ';
      let lost = false;
      await desktop.route('**/api/rooms/*/messages',async route => {
        if (lost || route.request().method()!=='POST') return route.continue();
        const upstream = await route.fetch();
        assert.equal(upstream.status(),201);
        lost = true;
        await route.abort();
      });
      await field.fill(exact);
      await desktop.getByRole('button',{name:'送信',exact:true}).click();
      await desktop.getByRole('article').filter({hasText:exact}).waitFor();
      assert.equal(await field.inputValue(),exact);
      await desktop.getByRole('button',{name:'送信',exact:true}).click();
      await desktop.waitForFunction(() => document.getElementById('composer-text').value==='');
      const delivered = desktop.getByRole('article').filter({hasText:exact});
      await delivered.first().waitFor();
      assert.equal(await delivered.count(),stage==='adversarial2-before'?2:1);
      console.log(stage==='adversarial2-before'?'A2 reproduced: retry delivered duplicate':'A2 passed: response loss and retry resulted in one message');

    }
    assert.deepEqual(issues,[]);
  }
} finally {
  await browser?.close();
  await stop();
}
