import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeCloudflareMailer} from '../delivery.mjs';

test('Cloudflare通知メールはTowaNoteの専用アドレスと表示名からだけ送る',async()=>{
  const sent=[];
  const notify=makeCloudflareMailer({async send(value){sent.push(value);return {messageId:'mock-id'};}});
  assert.equal(makeCloudflareMailer(),undefined);
  await notify({to:'member@example.test',subject:'新着のお知らせ',text:'https://towanote.gurank.org/',
    from:'other@example.test',replyTo:'other@example.test',idempotencyKey:'internal-token'});
  assert.deepEqual(sent,[{
    from:{name:'TowaNote',email:'notifications@notify.towanote.gurank.org'},
    to:'member@example.test',subject:'新着のお知らせ',text:'https://towanote.gurank.org/'
  }]);
});
