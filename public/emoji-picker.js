import { e, button } from './ui.js';

const categories = Object.freeze([
  { id:'all', label:'すべて' },
  { id:'faces', label:'表情' },
  { id:'people', label:'人・手' },
  { id:'work', label:'仕事' },
  { id:'nature', label:'自然' },
  { id:'food', label:'食べ物' },
  { id:'activity', label:'活動' },
  { id:'travel', label:'移動' },
  { id:'objects', label:'もの' },
  { id:'symbols', label:'記号' }
]);

const catalog = [
  ['😀','にっこり笑顔','faces','笑う うれしい'],
  ['😃','大きな笑顔','faces','笑う 楽しい'],
  ['😄','目も笑っている笑顔','faces','笑う うれしい'],
  ['😁','満面の笑顔','faces','にこにこ'],
  ['😆','大笑い','faces','爆笑 うれしい'],
  ['😂','うれし泣き','faces','笑い 涙'],
  ['🤣','転げ回って笑う顔','faces','爆笑 涙'],
  ['😊','ほほえむ顔','faces','笑顔 安心'],
  ['🙂','ほほえみ','faces','笑顔'],
  ['😉','ウインク','faces','合図'],
  ['🥰','ハートの笑顔','faces','好き 愛'],
  ['😍','目がハートの笑顔','faces','好き かわいい'],
  ['😘','投げキッス','faces','好き 愛'],
  ['😋','おいしい顔','faces','食事 舌'],
  ['😎','サングラスの笑顔','faces','かっこいい'],
  ['🤔','考える顔','faces','検討 疑問'],
  ['😮','驚いた顔','faces','びっくり'],
  ['😢','泣き顔','faces','悲しい 涙'],
  ['😭','大泣き','faces','悲しい 涙'],
  ['😠','怒った顔','faces','怒り 不満'],
  ['😴','眠っている顔','faces','睡眠 おやすみ'],
  ['🥳','お祝いする顔','faces','パーティー 誕生日'],

  ['👋','手を振る','people','こんにちは さようなら'],
  ['🤚','上げた手','people','挙手 ストップ'],
  ['🖐️','開いた手','people','パー 5'],
  ['✋','手のひら','people','挙手 ストップ'],
  ['👌','オーケーの手','people','了解 OK'],
  ['🤌','指をすぼめた手','people','少し'],
  ['✌️','ピース','people','勝利 2'],
  ['🤞','幸運を祈る手','people','祈り 約束'],
  ['🤟','愛してるの手話','people','好き'],
  ['🤘','ロックの手','people','音楽'],
  ['👍','親指を上げる','people','いいね 賛成'],
  ['👎','親指を下げる','people','よくない 反対'],
  ['👏','拍手','people','おめでとう すごい'],
  ['🙌','両手を上げる','people','万歳 やった'],
  ['🙏','手を合わせる','people','お願い ありがとう'],
  ['💪','力こぶ','people','頑張る 強い'],
  ['🤝','握手','people','協力 契約'],
  ['🙋','手を上げる人','people','質問 挙手'],

  ['💼','仕事かばん','work','ビジネス 通勤'],
  ['🧑‍💻','パソコンを使う人','work','開発 作業'],
  ['🧑‍🏫','先生','work','説明 研修'],
  ['🧑‍⚕️','医療従事者','work','病院 医師'],
  ['🧑‍🔧','整備士','work','修理 メンテナンス'],
  ['🧑‍🎨','アーティスト','work','制作 デザイン'],
  ['🧑‍🍳','料理人','work','調理 シェフ'],
  ['📊','棒グラフ','work','資料 分析'],
  ['📈','上昇グラフ','work','成長 売上'],
  ['📉','下降グラフ','work','低下 売上'],
  ['🗓️','卓上カレンダー','work','予定 日程'],
  ['✅','完了チェック','work','済み タスク'],

  ['🌞','顔のある太陽','nature','晴れ 朝'],
  ['☀️','太陽','nature','晴れ 天気'],
  ['🌤️','晴れ時々曇り','nature','天気'],
  ['☁️','雲','nature','曇り 天気'],
  ['🌧️','雨雲','nature','雨 天気'],
  ['❄️','雪の結晶','nature','冬 寒い'],
  ['🌈','虹','nature','天気 カラフル'],
  ['🌙','三日月','nature','夜 おやすみ'],
  ['⭐','星','nature','夜 お気に入り'],
  ['🌸','桜','nature','春 花'],
  ['🌻','ひまわり','nature','夏 花'],
  ['🍀','四つ葉のクローバー','nature','幸運 植物'],
  ['🌿','ハーブ','nature','葉 植物'],
  ['🐶','犬の顔','nature','動物 ペット'],
  ['🐱','猫の顔','nature','動物 ペット'],

  ['🍎','りんご','food','果物 赤'],
  ['🍊','みかん','food','果物 オレンジ'],
  ['🍓','いちご','food','果物 赤'],
  ['🍇','ぶどう','food','果物 紫'],
  ['🍞','パン','food','朝食'],
  ['🥐','クロワッサン','food','パン 朝食'],
  ['🍙','おにぎり','food','ごはん 米'],
  ['🍜','ラーメン','food','麺 食事'],
  ['🍣','すし','food','寿司 和食'],
  ['🍛','カレーライス','food','食事'],
  ['🍰','ショートケーキ','food','お祝い デザート'],
  ['🍫','チョコレート','food','お菓子 甘い'],
  ['☕','温かい飲み物','food','コーヒー お茶'],
  ['🍵','湯のみ','food','お茶 緑茶'],
  ['🥂','乾杯','food','お祝い グラス'],

  ['⚽','サッカーボール','activity','スポーツ'],
  ['⚾','野球ボール','activity','スポーツ'],
  ['🏀','バスケットボール','activity','スポーツ'],
  ['🎾','テニス','activity','スポーツ'],
  ['🏃','走る人','activity','運動 ランニング'],
  ['🚶','歩く人','activity','散歩 徒歩'],
  ['🎨','絵の具パレット','activity','美術 制作'],
  ['🎵','音符','activity','音楽'],
  ['🎤','マイク','activity','歌 発表'],
  ['🎮','ゲームコントローラー','activity','遊び'],
  ['🎁','プレゼント','activity','贈り物 お祝い'],
  ['🎉','クラッカー','activity','お祝い パーティー'],

  ['🚗','自動車','travel','車 移動'],
  ['🚕','タクシー','travel','車 移動'],
  ['🚌','バス','travel','移動 交通'],
  ['🚃','電車','travel','鉄道 移動'],
  ['🚄','新幹線','travel','鉄道 旅行'],
  ['✈️','飛行機','travel','旅行 空港'],
  ['🚲','自転車','travel','移動 サイクリング'],
  ['🚀','ロケット','travel','宇宙 発射'],
  ['🏠','家','travel','自宅 ホーム'],
  ['🏢','オフィスビル','travel','会社 建物'],
  ['🏥','病院','travel','医療 建物'],
  ['📍','現在地ピン','travel','場所 地図'],

  ['📱','スマートフォン','objects','携帯 電話'],
  ['💻','ノートパソコン','objects','PC コンピューター'],
  ['⌨️','キーボード','objects','入力 パソコン'],
  ['🖨️','プリンター','objects','印刷'],
  ['📷','カメラ','objects','写真 撮影'],
  ['🎧','ヘッドホン','objects','音楽 聞く'],
  ['🔔','ベル','objects','通知 お知らせ'],
  ['🔑','鍵','objects','キー ロック'],
  ['✉️','封筒','objects','メール 手紙'],
  ['📌','押しピン','objects','固定'],
  ['📝','メモ','objects','書く ノート'],
  ['📎','クリップ','objects','添付'],
  ['📁','フォルダー','objects','書類 ファイル'],
  ['📚','本の山','objects','勉強 読書'],
  ['💡','電球','objects','アイデア ひらめき'],
  ['🔍','虫眼鏡','objects','検索 調べる'],
  ['⏰','目覚まし時計','objects','時間 アラーム'],
  ['⌛','砂時計','objects','時間 待つ'],

  ['❤️','赤いハート','symbols','好き 愛'],
  ['🧡','オレンジのハート','symbols','好き 愛'],
  ['💛','黄色いハート','symbols','好き 愛'],
  ['💚','緑のハート','symbols','好き 愛'],
  ['💙','青いハート','symbols','好き 愛'],
  ['💜','紫のハート','symbols','好き 愛'],
  ['💯','100点','symbols','満点 完璧'],
  ['✨','きらきら','symbols','輝き きれい'],
  ['🔥','炎','symbols','熱い 人気'],
  ['🎯','的中','symbols','目標 正解'],
  ['⭕','丸印','symbols','正解 OK'],
  ['❌','バツ印','symbols','不正解 NG'],
  ['❗','赤い感嘆符','symbols','重要 注意'],
  ['❓','赤い疑問符','symbols','質問 疑問'],
  ['⚠️','警告','symbols','注意 危険'],
  ['🔒','鍵がかかった錠','symbols','非公開 セキュリティ']
];

export const emojiCatalog = Object.freeze(catalog.map(([emoji,name,category,keywords]) =>
  Object.freeze({emoji,name,category,keywords})
));

const normalize = value => String(value || '').normalize('NFKC').toLocaleLowerCase('ja').replace(/\s+/g,'');

export function emojiPicker({onSelect} = {}) {
  if (onSelect !== undefined && typeof onSelect !== 'function') {
    throw new TypeError('onSelectには関数を指定してください');
  }

  let selectedCategory = 'all';
  let query = '';
  const categoryButtons = new Map();
  const summary = e('p',{class:'towa-emoji-summary',role:'status','aria-live':'polite'});
  const grid = e('div',{class:'towa-emoji-grid','aria-label':'絵文字一覧'});
  const empty = e('p',{class:'towa-emoji-empty'},'該当する絵文字はありません');
  empty.hidden = true;

  const visibleItems = () => {
    const needle = normalize(query);
    return emojiCatalog.filter(item => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;
      if (!needle) return true;
      const categoryName = categories.find(category => category.id === item.category)?.label || '';
      return normalize(`${item.name} ${item.keywords} ${categoryName}`).includes(needle);
    });
  };

  const render = () => {
    const items = visibleItems();
    grid.replaceChildren(...items.map(item => button(item.emoji,() => onSelect?.(item.emoji,item),{
      class:'towa-emoji-choice',
      'aria-label':item.name,
      title:item.name,
      'data-emoji':item.emoji,
      'data-emoji-category':item.category
    })));
    summary.textContent = `${items.length}個の絵文字`;
    empty.hidden = items.length !== 0;
    for (const [id,control] of categoryButtons) control.setAttribute('aria-pressed',String(id === selectedCategory));
  };

  const search = e('input',{
    class:'towa-emoji-search',
    type:'search',
    placeholder:'例　笑顔、拍手、仕事',
    'aria-label':'絵文字を検索',
    autocomplete:'off',
    enterkeyhint:'search'
  });
  search.addEventListener('input',() => {
    query = search.value;
    render();
  });
  search.addEventListener('keydown',event => {
    if (event.key !== 'ArrowDown') return;
    const firstChoice = grid.querySelector('.towa-emoji-choice');
    if (!firstChoice) return;
    event.preventDefault();
    firstChoice.focus();
  });

  const categoryStrip = e('div',{class:'towa-emoji-categories',role:'group','aria-label':'絵文字のカテゴリ'},
    ...categories.map(category => {
      const control = button(category.label,() => {
        selectedCategory = category.id;
        render();
      },{
        class:'towa-emoji-category',
        'aria-pressed':String(category.id === selectedCategory),
        'data-emoji-filter':category.id
      });
      categoryButtons.set(category.id,control);
      return control;
    })
  );

  const picker = e('section',{class:'towa-emoji-picker','aria-label':'絵文字を選択'},
    e('div',{class:'towa-emoji-toolbar'},search,categoryStrip),
    summary,
    grid,
    empty
  );
  render();
  return picker;
}

export function insertEmoji(field,emoji,start,end) {
  if (field.maxLength>=0 && field.value.length-(end-start)+emoji.length>field.maxLength) return false;
  field.setRangeText(emoji,start,end,'end');
  field.dispatchEvent(new Event('input',{bubbles:true}));
  return true;
}
