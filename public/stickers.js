import { otherAvatars, zodiacAvatars } from './avatars.js';

export const stickerCharacters = Object.freeze([...zodiacAvatars,...otherAvatars]);
const characters = new Map(stickerCharacters.map(character => [character.id,character]));

export const stickerCategories = Object.freeze([
  ['greeting','あいさつ'], ['thanks','感謝・お祝い'], ['reply','返事・連絡'], ['feeling','気持ち'], ['support','応援・いたわり']
].map(([id,label]) => Object.freeze({id,label})));

// Asset cells follow this order. Keep identifiers stable once published.
export const stickerScenes = Object.freeze([
  ['morning','おはようございます','greeting','rise','朝 おはよう'],
  ['hello','こんにちは','greeting','wave','昼'],
  ['evening','こんばんは','greeting','peek','夜'],
  ['good-night','おやすみなさい','greeting','rest','夜 眠い 寝る'],
  ['welcome','ようこそ！','greeting','wave','歓迎 初めまして'],
  ['welcome-back','おかえりなさい','greeting','offer','帰宅'],
  ['home','ただいま','greeting','peek','帰宅'],
  ['heading-out','いってきます','greeting','dash','外出 出発'],
  ['see-you','またね！','greeting','wave','さようなら バイバイ'],
  ['nice-to-meet','よろしくお願いします','greeting','bow','挨拶 初めまして'],
  ['good-work','お疲れさまです','support','offer','休憩 仕事'],
  ['tea-break','ひと休みしましょう','support','rest','休憩 お茶'],
  ['done','おわりました！','reply','lift','完了 終了'],
  ['congrats','おめでとうございます','thanks','jump','お祝い 祝'],
  ['milestone','お祝いです！','thanks','offer','花束 記念日 おめでとう'],
  ['birthday','お誕生日おめでとう','thanks','lift','誕生日 バースデー'],
  ['thanks','ありがとうございます','thanks','bow','感謝 ありがとう お礼'],
  ['many-thanks','本当にありがとう','thanks','offer','感謝 お礼'],
  ['delighted-thanks','とってもうれしいです','thanks','hug','感謝 うれしい'],
  ['you-are-welcome','どういたしまして','thanks','offer','お礼'],
  ['sorry','ごめんなさい','reply','bow','謝罪 すみません'],
  ['excuse-me','失礼しました','reply','bow','謝罪 すみません'],
  ['please','お願いします','reply','offer','お願い 依頼'],
  ['pardon','すみません','reply','peek','お詫び 声かけ'],
  ['checking','確認します','reply','peek','チェック'],
  ['understood','承知しました','reply','lift','了解 承知 OK'],
  ['okay','大丈夫です！','reply','wave','OK いいよ'],
  ['one-moment','少々お待ちください','reply','peek','待って 待機'],
  ['later','あとで連絡します','reply','rest','後で 返信'],
  ['send-it','お送りします','reply','offer','送信 共有'],
  ['on-my-way','いま向かっています','reply','dash','移動 いま行く'],
  ['helpful','助かりました','thanks','hug','感謝 お礼'],
  ['happy','うれしい！','feeling','hug','嬉しい 喜び'],
  ['hooray','やったー！','feeling','jump','喜び 成功'],
  ['laugh','笑っちゃった','feeling','jump','笑い 面白い'],
  ['love','大好き！','feeling','hug','ハート 好き'],
  ['applause','すばらしい！','support','jump','拍手 すごい'],
  ['cheer','応援しています！','support','wave','頑張れ ファイト'],
  ['rooting','ファイト！','support','lift','応援 がんばれ'],
  ['proud','よくできました！','support','lift','がんばった ほめる'],
  ['surprised','びっくり！','feeling','jump','驚き えっ'],
  ['thinking','どうしよう…','feeling','peek','悩む 考える'],
  ['sad','しょんぼり','feeling','rest','悲しい 涙 泣く'],
  ['frustrated','くやしい！','feeling','dash','悔しい 怒る'],
  ['get-well','お大事に','support','offer','体調 風邪'],
  ['take-it-easy','無理しないでね','support','rest','休む 休息'],
  ['shy','照れちゃう','feeling','peek','恥ずかしい'],
  ['relieved','ほっとしました','feeling','rest','安心 よかった'],
  ['schedule','予定を確認します','reply','peek','カレンダー 日程'],
  ['note','メモしました','reply','lift','記録 了解']
].map(([id,label,category,pose,keywords],cell) => Object.freeze({id,label,category,pose,keywords,cell})));

const scenes = new Map(stickerScenes.map(scene => [scene.id,scene]));

const illustratedStickers = new Set([
  'mouse:hello','mouse:understood','mouse:sorry','mouse:get-well',
  'mouse:congrats','mouse:nice-to-meet','mouse:cheer','mouse:see-you',
  'rabbit:morning','cat:thanks','fox:sorry','dog:cheer'
]);

const handLetteredStickers = new Set([
  'red-panda:morning','panda:thanks','otter:good-work','cat:good-night','fox:checking',
  'rooster:birthday','dog:okay','penguin:rooting','mouse:note','frog:take-it-easy',
  'owl:schedule','red-panda:evening','sheep:you-are-welcome','raccoon:one-moment',
  'bear:done','horse:on-my-way','mouse:tea-break','capybara:hello','koala:surprised',
  'giraffe:happy','elephant:send-it','lion:relieved','tiger:frustrated','turtle:helpful',
  'monkey:later','dolphin:see-you','cow:welcome','dragon:hooray','snake:please',
  'boar:heading-out','zebra:love','rabbit:welcome-back','rooster:home','cat:applause',
  'capybara:shy'
]);

export function stickerImagePath(characterId,sceneId) {
  const id=characterId+':'+sceneId;
  if (handLetteredStickers.has(id)) return '/icons/stickers-v5/'+characterId+'/'+sceneId+'.webp';
  const version=illustratedStickers.has(id)?4:3;
  return '/icons/stickers-v'+version+'/'+characterId+'/'+sceneId+'.webp';
}

export function findSticker(id) {
  if (typeof id !== 'string' || id.length > 64) return null;
  const divider = id.indexOf(':');
  if (divider === -1) return null;
  const character = characters.get(id.slice(0,divider));
  const scene = scenes.get(id.slice(divider+1));
  return character && scene ? {id,character,scene,imagePath:stickerImagePath(character.id,scene.id)} : null;
}

export const mascotReactions = Object.freeze([
  ['like','いいね'], ['heart','共感・ハート'], ['laugh','笑った'], ['applause','拍手'],
  ['wave','手を振る'], ['thanks','ありがとう'], ['surprise','びっくり'], ['cry','泣いた'],
  ['sorry','ごめんね'], ['thinking','考え中'], ['celebrate','お祝い'], ['agree','了解'],
  ['sleep','おやすみ'], ['tea','ひと休み'], ['cheer','応援'], ['adoration','大好き'],
  ['watch','確認中'], ['sweat','あせった'], ['strength','まかせて'], ['grumpy','ぷんぷん'],
  ['idea','ひらめいた'], ['attention','注目'], ['peace','ピース'], ['support','気持ちを届ける'], ['sparkle','すてき']
].map(([id,label],cell) => Object.freeze({id:'towa-'+id,label,cell})));

const reactions = new Map(mascotReactions.map(reaction => [reaction.id,reaction]));
export const legacyReactions = Object.freeze(['👍','✅','👏','👀','🎉']);
export const findReaction = id => reactions.get(id);
export const isReaction = id => reactions.has(id) || legacyReactions.includes(id);
