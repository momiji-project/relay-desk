const defineTheme = ([id,name,description,chrome]) => Object.freeze({id,name,description,chrome});

// Theme ids are persisted on the client. Keep published ids stable.
export const chatThemes = Object.freeze([
  ['moss','モスグリーン','深い苔色と生成りで落ち着く標準配色','#31472f'],
  ['slate','ブルーグレー','端正な青みのグレーで情報を見渡しやすく','#33485e'],
  ['sage','セージ','やわらかな緑と清潔感のある白','#355744'],
  ['sand','サンド','ノートの紙に近い、あたたかなベージュ','#5d4935'],
  ['navy','ミッドナイトネイビー','引き締まった濃紺と明るいブルーグレー','#172d4f'],
  ['ocean','オーシャン','穏やかな青緑で集中しやすい配色','#134f58'],
  ['rose','ダスティローズ','上品なくすみローズと淡い生成り','#663b47'],
  ['plum','プラム','静かな紫とライラックの知的な配色','#4b375f'],
  ['graphite','グラファイト','無彩色を基調に青灰を添えた端正な配色','#303b42'],
  ['indigo','インディゴ','落ち着いた藍色と淡い藤色','#373d75']
].map(defineTheme));

const themesById = new Map(chatThemes.map(theme => [theme.id,theme]));

export function findChatTheme(id) {
  return typeof id === 'string' ? themesById.get(id) ?? null : null;
}
