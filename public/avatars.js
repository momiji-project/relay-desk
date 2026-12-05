const spriteColumns = 6;
const zodiac = [
  ['mouse','ネズミ'], ['cow','ウシ'], ['tiger','トラ'], ['rabbit','ウサギ'], ['dragon','リュウ'], ['snake','ヘビ'],
  ['horse','ウマ'], ['sheep','ヒツジ'], ['monkey','サル'], ['rooster','ニワトリ'], ['dog','イヌ'], ['boar','イノシシ'],
];
const others = [
  ['cat','ネコ'], ['fox','キツネ'], ['bear','クマ'], ['panda','パンダ'], ['koala','コアラ'], ['penguin','ペンギン'],
  ['lion','ライオン'], ['elephant','ゾウ'], ['giraffe','キリン'], ['zebra','シマウマ'], ['capybara','カピバラ'], ['red-panda','レッサーパンダ'],
  ['otter','カワウソ'], ['frog','カエル'], ['owl','フクロウ'], ['dolphin','イルカ'], ['turtle','ウミガメ'], ['raccoon','アライグマ']
];

// Artwork order is row-major, with the zodiac occupying the first two rows.
function spriteEntries(entries, offset = 0) {
  return Object.freeze(entries.map(([id,label],index) => {
    const cell = offset + index;
    return Object.freeze({id,label,col:cell % spriteColumns,row:Math.floor(cell / spriteColumns)});
  }));
}
export const zodiacAvatars = spriteEntries(zodiac);
export const otherAvatars = spriteEntries(others,zodiac.length);

const legacy = new Map([
  ['sun','lion'], ['leaf','rabbit'], ['wave','dolphin'], ['plum','red-panda'],
  ['sky','owl'], ['rose','fox'], ['amber','cat'], ['slate','panda']
]);
const byId = new Map([...zodiacAvatars,...otherAvatars].map(animal => [animal.id,animal]));
export const defaultAvatar = 'rabbit';
export const avatarImageSize = 128;
export const isCustomAvatar = id => typeof id === 'string' && /^custom-[a-f0-9]{32}$/.test(id);
export const legacyAvatarKeys = Object.freeze([...legacy.keys()]);
export const avatarKeys = Object.freeze([...legacyAvatarKeys,...byId.keys()]);
export const findAnimal = id => byId.get(legacy.get(id) ?? id);
