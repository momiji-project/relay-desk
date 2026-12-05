import { $, e, icon, button, iconButton, avatar, excerpt, formatDate, formatTime } from './ui.js';

const webDemo = /^\/demo\/?$/.test(location.pathname);
const entryPath = webDemo ? '/demo' : '/';

const state = {
  me:null, inbox:[], current:null, rows:[], pins:[], members:[], older:false, jump:false,
  modes:new Map(), sending:new Set(), generation:0, stream:null, timer:null
};
const currentRoom = () => state.inbox.find(room => room.id === state.current);
const emojiOptions = ['👍','✅','👏','👀','🎉'];
let toastTimeout;
let refreshTimer;
let refreshBusy = false;
let refreshAgain = false;

async function api(path, method='GET', body) {
  const options = {method};
  if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers = {'Content-Type':'application/json'};
  }
  const res = await fetch((webDemo ? '/demo' : '')+path,options);
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401 && state.me) location.reload();
    throw new Error(data.error || '操作を完了できませんでした。');
  }
  return data;
}
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { $('toast').hidden = true; },4200);
}
function call(fn) {
  return async event => {
    try { await fn(event); } catch (error) { toast(error.message); }
  };
}
function setConnected(ok) {
  $('connection').textContent = ok ? '接続済み' : '再接続中';
  $('connection').classList.toggle('offline',!ok);
}
function openDialog(title,...children) {
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(...children);
  if (!$('dialog').open) $('dialog').showModal();
  const input = $('dialog-body').querySelector('input');
  if (input) input.focus();
}
function closeDialog() { if ($('dialog').open) $('dialog').close(); }
function empty(text) { return e('p',{class:'empty-note'},text); }
function headingSymbol(room, normal = false) {
  return room.kind === 'room' ? e('span',{class:normal?'room-symbol':'row-symbol',icon:'hash'}) : avatar(room,normal?'large':'tiny');
}
function draftKey(room) { return 'relay-draft:'+state.me.id+':'+room; }
function rememberDraft(room,value) {
  const key = draftKey(room);
  if (value) sessionStorage.setItem(key,value);
  else sessionStorage.removeItem(key);
}
function readDraft(room) { return sessionStorage.getItem(draftKey(room)) || ''; }
function pendingKey(room) { return 'relay-send:'+state.me.id+':'+room; }
function pendingSend(room,payload) {
  const key = pendingKey(room);
  const cached = sessionStorage.getItem(key);
  if (cached) {
    const previous = JSON.parse(cached);
    if (previous.body === payload.body && previous.reply === payload.reply) return previous.request;
  }
  const request = crypto.randomUUID();
  sessionStorage.setItem(key,JSON.stringify({...payload,request}));
  return request;
}
function initialConversation() {
  const stored = localStorage.getItem('relay-open:'+state.me.id);
  return state.inbox.find(r=>r.id===stored)?.id || state.inbox.find(r=>r.kind==='room')?.id || state.inbox[0]?.id;
}

function loginView(session, problem) {
  $('desk').hidden = true;
  $('login').hidden = false;
  const security = e('div',{class:'login-scope'}, e('span',{icon:'lock'}),'アカウントの認証は選択したサービスで行います');
  const providers = e('div',{class:'provider-buttons'});
  const form = e('div',{class:'login-form'});
  let code;
  if (session.accessCode) {
    code = e('input',{id:'entry-code',type:'password',maxlength:'200',autocomplete:'off',placeholder:'参加コード'});
    form.append(e('label',{for:'entry-code'},'ワークスペース参加コード'),code);
  }
  for (const [value,label] of [['google','Google'],['line','LINE']]) {
    const mark = e('span',{class:'provider-mark '+value,'aria-hidden':'true'},value==='google' ? 'G' : 'LINE');
    const authButton = button(label+'でサインイン',call(async () => {
      authButton.disabled = true;
      try {
        const response = await api('/auth/'+value+'/start','POST',{code:code?.value});
        window.location.assign(response.location);
      } finally { authButton.disabled = false; }
    }),{class:'button provider',disabled:!session.providers.includes(value)});
    authButton.prepend(mark);
    providers.append(authButton);
  }
  form.append(providers);
  if (!session.providers.length && !session.demo) form.append(empty('認証は設定待ちです。ワークスペースの管理者にお問い合わせください。'));
  if (problem) form.prepend(e('p',{role:'alert',class:'form-error'},problem));
  const local = e('div',{class:'demo-start'});
  if (session.demo) {
    for (const [id,label] of [['aki','秋山 玲奈'],['nao','田中 直樹'],['mina','佐藤 美咲']]) {
      local.append(button(label,call(async () => {
        await api('/api/demo','POST',{id});
        location.replace(entryPath);
      }),{class:'button demo-user','aria-label':label+'で体験'}));
    }
    form.append(e('section',{class:'login-demo'},
      e('b',{},webDemo?'公開体験版':'ローカル体験'),
      e('p',{},webDemo?'このブラウザ専用のサンプル会話です。セッションは1時間で終了します。':
        '別のブラウザやシークレットウィンドウで別の人を選ぶと、リアルタイムの会話を試せます。'),local));
  } else if (session.poll) {
    form.append(e('section',{class:'login-demo'},e('a',{class:'demo-entry',href:'/demo'},'サンプルデータで体験する →')));
  }
  $('login').replaceChildren(
    e('section',{class:'login-intro'},
      e('div',{class:'brand'},e('span',{class:'brand-mark','aria-hidden':'true'}),'Relay Desk'),
      e('div',{class:'login-lead'},e('h1',{},'仕事の会話が、\nここに集まる。'),e('p',{},'公開ルームでチームの情報を共有。個別の相談はダイレクトメッセージで。')),
      e('div',{class:'login-preview','aria-hidden':'true'},
        e('div',{class:'preview-head'},e('span',{class:'room-symbol',icon:'hash'}),e('strong',{},'プロジェクト推進')),
        e('div',{class:'preview-row'},avatar({name:'田中',color:1}),e('div',{},e('b',{},'田中 直樹'),e('p',{},'定例資料を共有しました。'))),
        e('div',{class:'preview-row'},avatar({name:'佐藤',color:2}),e('div',{},e('b',{},'佐藤 美咲'),e('p',{},'ありがとうございます。確認します。'))))),
    e('main',{class:'login-main'},e('div',{class:'login-card'},
      e('p',{class:'eyebrow'},'ワークスペースへ'),e('h2',{},'サインイン'),form,security))
  );
}

function renderNavList(id,rooms,label) {
  const host = $(id);
  const buttons = rooms.map(room => {
    const row = button('',call(() => selectRoom(room.id)),{class:'nav-row'+(room.id===state.current?' selected':''),
      'aria-current':room.id===state.current?'true':null,'data-room':room.id});
    row.append(headingSymbol(room),e('span',{class:'nav-title'},room.title));
    if (room.muted) row.append(e('span',{class:'nav-quiet',icon:'mute','aria-label':'ミュート中'}));
    if (room.unread && !room.muted) row.append(e('span',{class:'unread','aria-label':room.unread+'件の未読'},room.unread>99?'99+':String(room.unread)));
    else if (room.favorite) row.append(e('span',{class:'nav-star',icon:'star','aria-label':'お気に入り'}));
    return row;
  });
  host.replaceChildren(...(buttons.length ? buttons : [empty(label)]));
}
function renderNav() {
  renderNavList('room-list',state.inbox.filter(r=>r.kind==='room'),'参加中のルームはありません');
  renderNavList('dm-list',state.inbox.filter(r=>r.kind==='dm'),'まだ個別の会話はありません');
}
function renderHeader() {
  const room = currentRoom();
  if (!room) {
    $('conversation-head').replaceChildren(e('div',{class:'conversation-titles'},e('h1',{},'会話')));
    return;
  }
  const description = room.kind==='room' ? (room.description || '誰でも見つけて参加できる公開ルーム') : 'あなたと '+room.title+' さんの会話';
  const buttons = e('div',{class:'header-actions'},
    iconButton(room.favorite?'お気に入りを解除':'お気に入りに追加','star',call(() => preferences({favorite:!room.favorite})),{'aria-pressed':!!room.favorite+'',class:'icon outlined'}),
    iconButton(room.muted?'通知ミュートを解除':'通知をミュート',room.muted?'mute':'bell',call(() => preferences({muted:!room.muted})),{'aria-pressed':!!room.muted+'',class:'icon outlined'}),
    iconButton('会話の詳細','info',() => {
      $('desk').classList.toggle('details-toggle');
    },{class:'icon outlined detail-trigger'}));
  $('conversation-head').replaceChildren(headingSymbol(room,true),
    e('div',{class:'conversation-titles'},e('h1',{},room.title),e('p',{},description)),buttons);
}

async function preferences(values) {
  if (!state.current) return;
  await api('/api/rooms/'+state.current+'/preferences','PATCH',values);
  await updateInbox();
  renderHeader();
  renderDetails();
}
function renderDetails() {
  const room = currentRoom();
  if (!room) { $('details').replaceChildren(); return; }
  const type = room.kind==='room' ? '公開ルーム' : 'ダイレクトメッセージ';
  const description = room.kind==='room' ? (room.description || '公開ルームに参加した人が会話に加われます。') : 'この会話は参加者2人だけに表示されます。';
  const memberList = state.members.slice(0,6).map(person => e('li',{},avatar(person,'small'),
    button(person.name,call(() => startDirect(person.id)),{class:'person-link',disabled:person.id===state.me.id}),
    person.owner ? e('small',{class:'member-role'},'管理者') : null));
  const pinList = state.pins.slice(0,3).map(m => button('',call(() => selectRoom(m.room,m.id)),{class:'pin-card'}));
  pinList.forEach((card,index) => {
    const m = state.pins[index];
    card.append(e('span',{class:'pin-name'},m.name),e('span',{},excerpt(m.body,68)));
  });
  const pinPanel = e('section',{class:'details-section'},
    e('div',{class:'details-sub'},e('h3',{icon:'pin'},'固定メッセージ'),e('span',{},String(state.pins.length))),
    ...(pinList.length ? pinList : [empty('固定されたメッセージはありません')]),
    state.pins.length > 3 ? button('すべての固定メッセージ',() => showMessageList('固定メッセージ',state.pins),{class:'text-button'}) : null);
  const memberPanel = e('section',{class:'details-section'},
    e('div',{class:'details-sub'},e('h3',{icon:'users'},'参加者'),e('span',{},String(room.members))),
    e('ul',{class:'members'},...memberList),
    room.members>6 ? button('参加者を表示',() => openDialog('参加者',e('ul',{class:'members'},...state.members.map(person =>
      e('li',{},avatar(person,'small'),button(person.name,call(async () => {
        closeDialog();
        await startDirect(person.id);
      }),{class:'person-link',disabled:person.id===state.me.id}),person.owner ? e('small',{class:'member-role'},'管理者') : null)))),{class:'text-button'}) : null);
  const leave = room.kind==='room' && room.owner!==state.me.id ? button('ルームから退出',() => {
    confirmDialog('ルームから退出しますか？','再参加するまで、会話履歴や新しいメッセージは表示されません。','退出する',async () => {
      await api('/api/rooms/'+room.id+'/leave','POST');
      await updateInbox();
      await selectRoom(initialConversation());
    });
  },{class:'text-button subtle-action'}) : null;
  $('details').replaceChildren(
    e('div',{class:'details-title'},e('h2',{},'会話の詳細'),iconButton('詳細を閉じる','x',() => $('desk').classList.remove('details-toggle'),{class:'icon detail-close'})),
    e('div',{class:'details-main'},e('span',{class:'room-kind',icon:room.kind==='room'?'hash':'lock'},type),e('h3',{},room.title),e('p',{},description)),
    pinPanel,memberPanel,...(leave?[leave]:[]));
}

function showMessageList(title, rows) {
  openDialog(title, resultList(rows));
}
function resultList(rows) {
  if (!rows.length) return empty('該当するメッセージはありません。');
  return e('div',{class:'results'}, ...rows.map(item => {
    const room = state.inbox.find(record => record.id===item.room);
    const itemButton = button('',call(async () => { closeDialog(); await selectRoom(item.room,item.id); }),{class:'result message-result'});
    itemButton.append(e('div',{class:'result-title'},e('b',{},item.name),e('small',{},(room?.title || '会話')+' · '+formatDate(item.at))),
      e('span',{},excerpt(item.body,155)));
    return itemButton;
  }));
}
function discover(peopleOnly = false) {
  const search = e('input',{type:'search',placeholder:peopleOnly?'名前で検索':'ルーム名・説明で検索','aria-label':'絞り込み',maxlength:80});
  const output = e('div',{class:'results'});
  let request = 0;
  let debounce;
  const fetchResults = async () => {
    const sequence = ++request;
    const data = await api('/api/discover?q='+encodeURIComponent(search.value));
    if (sequence!==request) return;
    const items = peopleOnly ? data.people.map(person => {
      const choose = button('',call(async () => { closeDialog(); await startDirect(person.id); }),{class:'result'});
      choose.append(avatar(person,'small'),e('b',{},person.name),e('span',{class:'result-right',icon:'arrow'}));
      return choose;
    }) : data.rooms.map(room => {
      const choose = button(room.joined?'開く':'参加する',call(async () => {
        if (!room.joined) await api('/api/rooms/'+room.id+'/join','POST');
        closeDialog();
        await updateInbox();
        await selectRoom(room.id);
      }),{class:room.joined?'button small-button':'button primary small-button','aria-label':room.title+'を'+(room.joined?'開く':'選んで参加する')});
      return e('div',{class:'result room-result'},e('span',{class:'workspace-icon',icon:'hash'}),
        e('div',{class:'result-content'},e('b',{},room.title),e('span',{},room.description || '公開ルーム'),e('small',{},room.members+'人が参加')),choose);
    });
    output.replaceChildren(...(items.length ? items : [empty(peopleOnly?'メンバーが見つかりません。':'公開ルームが見つかりません。')]));
  };
  search.addEventListener('input',() => {
    ++request;
    clearTimeout(debounce);
    debounce = setTimeout(call(fetchResults),180);
  });
  openDialog(peopleOnly?'ダイレクトメッセージを開始':'公開ルームを探す',search,output);
  void call(fetchResults)();
}
async function startDirect(peer) {
  if (peer===state.me.id) return;
  const {room} = await api('/api/dm','POST',{peer});
  await updateInbox();
  await selectRoom(room);
}
function searchDialog() {
  const search = e('input',{type:'search',placeholder:'会話内のキーワードを入力','aria-label':'検索キーワード',maxlength:120});
  const output = e('div',{},empty('参加中のルームとダイレクトメッセージを検索します。'));
  let pending;
  let request = 0;
  const perform = async () => {
    const sequence = ++request;
    const query = search.value.trim();
    const rows = query ? await api('/api/search?q='+encodeURIComponent(query)) : [];
    if (sequence===request) output.replaceChildren(query ? resultList(rows) : empty('検索語を入力してください。'));
  };
  search.addEventListener('input',() => {
    ++request;
    clearTimeout(pending);
    pending = setTimeout(call(perform),180);
  });
  search.addEventListener('keydown',event => {
    if (event.key==='Enter' && !event.isComposing) { event.preventDefault(); clearTimeout(pending); void call(perform)(); }
  });
  openDialog('メッセージを検索',search,output);
}
function createRoomDialog() {
  const title = e('input',{id:'room-name',maxlength:40,required:true,placeholder:'例：プロジェクト運営'});
  const desc = e('textarea',{id:'room-description',rows:3,maxlength:240,placeholder:'何を話すルームかを書いてください'});
  const submit = e('button',{class:'button primary',type:'submit'},'公開ルームを作成');
  const form = e('form',{class:'stack'},e('label',{for:'room-name'},'ルーム名'),title,
    e('label',{for:'room-description'},'ルームの説明（任意）'),desc,
    e('p',{class:'form-note',icon:'info'},'ワークスペース内で公開され、メンバーは自由に参加できます。'),
    e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const {room} = await api('/api/rooms','POST',{title:title.value,description:desc.value});
      closeDialog();
      await updateInbox();
      await selectRoom(room);
      toast('公開ルームを作成しました。');
    } finally { submit.disabled = false; }
  }));
  openDialog('公開ルームを作成',form);
}

function confirmDialog(title,body,action,work) {
  let confirm;
  confirm = button(action,call(async () => {
    confirm.disabled = true;
    try { await work(); closeDialog(); }
    finally { confirm.disabled = false; }
  }),{class:'button danger'});
  openDialog(title,e('p',{class:'form-copy'},body),
    e('div',{class:'form-actions'},button('キャンセル',closeDialog),confirm));
}
function accountDialog() {
  const name = e('input',{id:'profile-name',maxlength:40,required:true,value:state.me.name});
  const submit = e('button',{class:'button primary',type:'submit'},'変更を保存');
  const form = e('form',{class:'stack'},e('label',{for:'profile-name'},'表示名'),name,
    e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const profile = await api('/api/profile','PATCH',{name:name.value});
      state.me.name = profile.name;
      $('account').replaceChildren(avatar(state.me,'small',true));
      closeDialog();
      await refresh();
      toast('表示名を更新しました。');
    } finally { submit.disabled = false; }
  }));
  openDialog('アカウント設定',form,e('div',{class:'sign-out'},
    button('サインアウト',call(async () => {
      await api('/api/logout','POST');
      const prefixes = ['relay-draft:','relay-send:'].map(prefix => prefix+state.me.id+':');
      const keys = Object.keys(sessionStorage).filter(key => prefixes.some(prefix => key.startsWith(prefix)));
      for (const key of keys) sessionStorage.removeItem(key);
      location.replace(entryPath);
    }),{icon:'logout'})));
}

function messagePanel(m) {
  const room = currentRoom();
  const owned = m.uid===state.me.id;
  const tools = e('div',{class:'message-actions'},
    iconButton('返信','reply',() => mode('reply',m)),
    iconButton(m.saved?'保存を解除':'保存','bookmark',call(() => messageAction(m,'save',{enabled:!m.saved})),
      {'aria-pressed':!!m.saved+''}),
    iconButton('その他の操作','more',() => {
      const options = [
        button('返信',() => { closeDialog(); mode('reply',m); },{icon:'reply'}),
        button(m.saved?'保存を解除':'メッセージを保存',call(async () => {
          await messageAction(m,'save',{enabled:!m.saved});
          closeDialog();
        }),{icon:'bookmark'})
      ];
      if (owned) options.push(button('編集',() => { closeDialog(); mode('edit',m); },{icon:'edit'}));
      if (owned || room?.owner===state.me.id) options.push(button('削除する',() => {
        confirmDialog('メッセージを削除しますか？','本文とリアクションが削除され、元に戻せません。','削除する',
          () => messageAction(m,'delete',{}));
      },{class:'button danger'}));
      if (room?.owner===state.me.id || room?.kind==='dm') options.push(button(m.pinned?'固定を解除':'会話に固定',
        call(async () => { await messageAction(m,'pin',{enabled:!m.pinned}); closeDialog(); }),{icon:'pin'}));
      options.push(button('リアクションを追加',() => reactionDialog(m),{icon:'smile'}));
      openDialog('メッセージの操作',e('div',{class:'action-grid'},...options));
    }));
  const body = m.deleted ? e('p',{class:'message-deleted'},'削除されたメッセージ') : e('p',{class:'message-text'},m.body);
  const reply = m.reply && !m.deleted ? button('',call(async () => {
    if (!m.reply_body) return;
    await selectRoom(m.room,m.reply);
  }),{class:'quoted','aria-label':m.reply_body?m.reply_name+'さんの返信元へ移動':'返信元は表示できません',disabled:!m.reply_body}) : null;
  if (reply) reply.append(e('span',{icon:'reply'}),e('strong',{},m.reply_body ? m.reply_name : '返信元'),e('span',{},m.reply_body || '削除されました'));
  const reactions = m.reactions.map(r => button(r.emoji+' '+r.count,call(() =>
    messageAction(m,'reaction',{enabled:!r.mine,emoji:r.emoji})),{class:'reaction'+(r.mine?' active':''),'aria-pressed':!!r.mine+''}));
  if (!m.deleted) reactions.push(iconButton('リアクションを追加','smile',() => reactionDialog(m),{class:'icon reaction-add'}));
  return e('article',{class:'message'+(owned?' own':'')+(m.deleted?' deleted':''),id:'m-'+m.id,tabindex:'-1'},
    avatar(m),e('div',{class:'message-content'},
      e('header',{},e('b',{},m.name),owned?e('small',{class:'you'},'自分'):null,
        e('time',{datetime:new Date(m.at).toISOString()},formatTime(m.at)),
        m.edited && !m.deleted ? e('small',{},'編集済み'):null,m.pinned?e('span',{class:'message-pin',icon:'pin','aria-label':'固定済み'}):null),
      reply,body,!m.deleted?e('div',{class:'reactions'},...reactions):null),m.deleted?null:tools);
}
function reactionDialog(m) {
  openDialog('リアクションを追加',e('div',{class:'action-grid'},...emojiOptions.map(emoji => {
    const mine = m.reactions.some(r=>r.emoji===emoji && r.mine);
    return button(emoji,call(async () => { await messageAction(m,'reaction',{enabled:!mine,emoji}); closeDialog(); }),
      {class:'button reaction pick','aria-label':emoji+(mine?'を解除':'を追加'),'aria-pressed':mine+''});
  })));
}
async function messageAction(m, action, body) {
  await api('/api/messages/'+m.id+'/'+action,action==='edit'?'PATCH':'POST',body);
  await refresh();
  if (action==='save') toast(body.enabled?'メッセージを保存しました。':'保存を解除しました。');
}
function renderTimeline() {
  const nodes = [];
  if (state.jump) nodes.push(e('div',{class:'history-more'},
    button('前のメッセージ',call(loadOlder),{disabled:!state.older}),
    button('最新の会話に戻る',call(() => selectRoom(state.current)))));
  else if (state.older) nodes.push(e('div',{class:'history-more'},button('以前のメッセージを表示',call(loadOlder))));
  let day = '';
  for (const message of state.rows) {
    const label = formatDate(message.at);
    if (day!==label) nodes.push(e('div',{class:'date-rule'},e('time',{datetime:new Date(message.at).toISOString()},label)));
    day = label;
    nodes.push(messagePanel(message));
  }
  if (!state.rows.length) {
    const room = currentRoom();
    nodes.push(e('div',{class:'timeline-empty'},
      e('span',{class:'workspace-icon',icon:room?'chat':'compass'}),
      e('h2',{},room?'会話を始めましょう':'会話を選んでください'),
      e('p',{},room?'最初のメッセージを送信できます。':'公開ルームに参加するか、メンバーに直接メッセージを送れます。'),
      room ? null : e('div',{class:'action-grid'},
        button('公開ルームを探す',() => discover(),{class:'button primary'}),
        button('個別の会話を始める',() => discover(true)))));
  }
  $('messages').replaceChildren(...nodes);
}
function nearBottom() {
  const pane = $('timeline');
  return pane.scrollHeight-pane.scrollTop-pane.clientHeight<68;
}
function bottom() { $('timeline').scrollTop = $('timeline').scrollHeight; }
function followLatest(targetId) {
  if (!targetId) { bottom(); return; }
  const target = $('m-'+targetId);
  if (!target) return;
  target.classList.add('highlight');
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'center'});
}
async function loadOlder() {
  const room = state.current;
  const edge = state.rows[0]?.id;
  if (!room || !edge) return;
  const data = await api('/api/rooms/'+room+'/messages?before='+edge);
  if (room!==state.current || edge!==state.rows[0]?.id) return;
  const pane = $('timeline');
  const before = pane.scrollHeight;
  state.older = data.more;
  state.rows = [...data.rows,...state.rows];
  renderTimeline();
  pane.scrollTop += pane.scrollHeight-before;
}
function renderComposer(reset = false) {
  const room = currentRoom();
  $('composer-area').hidden = !room;
  if (!room) return;
  const status = state.modes.get(room.id);
  $('compose-mode').hidden = !status;
  $('compose-mode').replaceChildren();
  if (status) $('compose-mode').append(e('span',{icon:status.type==='edit'?'edit':'reply'}),
    e('span',{},status.type==='edit'?'メッセージを編集中':status.message.name+' さんに返信 · '+excerpt(status.message.body,54)),
    iconButton('キャンセル','x',() => cancelMode(room.id)));
  const field = $('composer-text');
  if (reset) field.value = status?.type==='edit' ? status.value : readDraft(room.id);
  field.placeholder = room.kind==='room' ? '# '+room.title+' にメッセージを送る' : room.title+' さんにメッセージを送る';
  $('room-scope').replaceChildren(e('span',{icon:room.kind==='room'?'hash':'lock'}),room.kind==='room'?'公開ルーム':'1対1の会話');
  $('send').firstElementChild.textContent = status?.type==='edit' ? '保存' : '送信';
  $('send').disabled = state.sending.has(room.id);
  field.readOnly = state.sending.has(room.id);
  $('composer-note').textContent = !status && field.value ? '下書きはこのタブに保存されます' : '';
}
function remember() {
  if (!state.current) return;
  const status = state.modes.get(state.current);
  if (status?.type==='edit') status.value = $('composer-text').value;
  else {
    const value = $('composer-text').value;
    rememberDraft(state.current,value);
    $('composer-note').textContent = !status && value ? '下書きはこのタブに保存されます' : '';
  }
}
function mode(type,m) {
  if (state.current!==m.room) return;
  remember();
  state.modes.set(m.room,{type,message:m,value:m.body});
  renderComposer(true);
  $('composer-text').focus();
}
function cancelMode(room) {
  state.modes.delete(room);
  renderComposer(true);
  $('composer-text').focus();
}
async function sendMessage(event) {
  event.preventDefault();
  const room = state.current;
  const value = $('composer-text').value.trim();
  if (!room || !value || state.sending.has(room)) return;
  const status = state.modes.get(room);
  state.sending.add(room);
  renderComposer();
  try {
    if (status?.type==='edit') await api('/api/messages/'+status.message.id+'/edit','PATCH',{body:value});
    else {
      const payload = {body:value,reply:status?.message.id};
      const request = pendingSend(room,payload);
      try {
        await api('/api/rooms/'+room+'/messages','POST',{...payload,request});
      } catch (error) {
        if (error instanceof TypeError) throw new Error('送信の応答を確認できませんでした。同じメッセージを再送できます。');
        throw error;
      }
      sessionStorage.removeItem(pendingKey(room));
      rememberDraft(room,'');
    }
    state.modes.delete(room);
    if (state.current===room) {
      await selectRoom(room);
      $('composer-text').focus();
    }
  } finally {
    state.sending.delete(room);
    renderComposer();
  }
}

async function updateInbox() {
  state.inbox = await api('/api/inbox');
  renderNav();
}
async function loadRoom(id, target, generation) {
  const [history,members,pins] = await Promise.all([
    api('/api/rooms/'+id+'/messages'+(target?'?around='+target:'')),api('/api/rooms/'+id+'/members'),api('/api/rooms/'+id+'/pins')
  ]);
  if (generation!==state.generation) return;
  state.rows = history.rows;
  state.older = history.more;
  state.members = members;
  state.pins = pins;
  renderTimeline();
  renderDetails();
  followLatest(target);
  seeLatest();
}
async function selectRoom(id, target) {
  if (state.current !== id) remember();
  const generation = ++state.generation;
  state.current = id || null;
  state.jump = !!target;
  state.rows = [];
  state.members = [];
  state.pins = [];
  state.older = false;
  $('desk').classList.remove('nav-open');
  $('latest').hidden = !target;
  if (id) localStorage.setItem('relay-open:'+state.me.id,id);
  renderNav();
  renderHeader();
  renderDetails();
  renderComposer(true);
  renderTimeline();
  if (id) await loadRoom(id,target,generation);
}
let seenNotice;
function seeLatest() {
  if (!state.current || state.jump || document.visibilityState!=='visible' || !nearBottom()) return;
  const room = currentRoom();
  const id = state.rows.at(-1)?.id;
  if (!id || !room || id<=room.seen || seenNotice===room.id+':'+id) return;
  const pending = room.id+':'+id;
  seenNotice = pending;
  api('/api/rooms/'+room.id+'/seen','POST',{id}).then(updateInbox).catch(() => {}).finally(() => {
    if (seenNotice===pending) seenNotice = null;
  });
}
async function refresh() {
  if (refreshBusy) { refreshAgain = true; return; }
  refreshBusy = true;
  try {
    await updateInbox();
    const room = currentRoom();
    if (!room && state.current) { await selectRoom(initialConversation()); return; }
    if (!room) return;
    const generation = state.generation;
    const visibleAtEnd = nearBottom();
    const [members,pins,changes] = await Promise.all([
      api('/api/rooms/'+room.id+'/members'),api('/api/rooms/'+room.id+'/pins'),
      state.jump ? Promise.resolve(null) : api('/api/rooms/'+room.id+'/messages')
    ]);
    if (generation!==state.generation) return;
    if (changes) {
      const pane = $('timeline');
      const top = pane.scrollTop;
      const oldLast = state.rows.at(-1)?.id || 0;
      const edge = changes.rows[0]?.id || 0;
      const previous = state.rows.filter(m=>m.id<edge && (!visibleAtEnd || state.rows.length>50));
      state.rows = [...previous,...changes.rows];
      state.older = previous.length ? state.older : changes.more;
      renderTimeline();
      if (visibleAtEnd) bottom();
      else {
        pane.scrollTop = top;
        $('latest').hidden = oldLast >= (state.rows.at(-1)?.id || 0) && $('latest').hidden;
      }
      seeLatest();
    }
    state.members = members;
    state.pins = pins;
    renderHeader();
    renderDetails();
  } finally {
    refreshBusy = false;
    if (refreshAgain) { refreshAgain = false; requestRefresh(); }
  }
}
function requestRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refresh().catch(() => {}); },160);
}
function connectPolling() {
  let lastRevision;
  let running = false;
  const poll = async () => {
    if (running || document.visibilityState !== 'visible') return;
    running = true;
    try {
      const {revision} = await api('/api/revision');
      if (revision !== lastRevision) {
        await refresh();
        lastRevision = revision;
      }
      setConnected(true);
    } catch {
      setConnected(false);
    } finally { running = false; }
  };
  void poll();
  state.timer = setInterval(poll,8000);
  document.addEventListener('visibilitychange',poll);
}
function connect() {
  state.stream = new EventSource('/api/events');
  state.stream.addEventListener('ready',() => { setConnected(true); requestRefresh(); });
  state.stream.addEventListener('update',requestRefresh);
  state.stream.onerror = () => { setConnected(false); };
  state.timer = setInterval(() => {
    if (state.stream.readyState !== EventSource.OPEN && document.visibilityState === 'visible') requestRefresh();
  },12000);
}

$('explore').onclick = () => discover();
$('start-dm').onclick = () => discover(true);
$('create-room').onclick = createRoomDialog;
$('global-search').onclick = searchDialog;
$('saved').onclick = call(async () => openDialog('保存済みメッセージ',resultList(await api('/api/saved'))));
$('account').onclick = accountDialog;
$('show-nav').onclick = () => $('desk').classList.toggle('nav-open');
$('latest').onclick = call(() => selectRoom(state.current));
$('emoji').onclick = () => {
  openDialog('絵文字を挿入',e('div',{class:'action-grid'},...emojiOptions.map(emoji => button(emoji,() => {
    closeDialog();
    const field = $('composer-text');
    field.setRangeText(emoji,field.selectionStart,field.selectionEnd,'end');
    remember();
    field.focus();
  },{class:'button reaction pick'}))));
};
$('help').onclick = () => openDialog('Relay Desk の使い方',
  e('div',{class:'help-list'},
    e('h3',{},'公開ルーム'),e('p',{},'「公開ルームを探す」で参加できます。「＋」から新しいルームを作成できます。'),
    e('h3',{},'ダイレクトメッセージ'),e('p',{},'「ダイレクトメッセージ」の「＋」で相手を選びます。会話は当事者だけに表示されます。'),
    e('h3',{},'キーボード'),e('p',{},'Cmd / Ctrl + K で検索。Enter で送信、Shift + Enter で改行します。')));
$('composer').addEventListener('submit',call(sendMessage));
$('composer-text').addEventListener('input',remember);
$('composer-text').addEventListener('keydown',event => {
  if (event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229 && !matchMedia('(pointer: coarse)').matches) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
});
$('timeline').addEventListener('scroll',() => {
  if (nearBottom() && !state.jump) { $('latest').hidden = true; seeLatest(); }
},{passive:true});
document.addEventListener('visibilitychange',() => {
  if (document.visibilityState==='visible' && state.me) { requestRefresh(); seeLatest(); }
});
document.addEventListener('keydown',event => {
  if (state.me && (event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k') {
    event.preventDefault();
    searchDialog();
  }
});
function oauthProblem() {
  const problem = new URL(location.href).searchParams.get('login');
  if (!problem) return '';
  history.replaceState(null,'','/');
  return problem==='failed'?'認証を完了できませんでした。もう一度お試しください。':'認証が中断されました。もう一度お試しください。';
}
async function start() {
  try {
    const session = await api('/api/session');
    state.me = session.me;
    if (!state.me) { loginView(session,oauthProblem()); return; }
    $('account').replaceChildren(avatar(state.me,'small',true));
    $('demo-badge').hidden = !session.demo;
    if (session.demo) $('desk').classList.add('demo');
    $('desk').hidden = false;
    await updateInbox();
    await selectRoom(initialConversation());
    if (session.poll) connectPolling(); else connect();
  } catch (error) {
    if (!state.me) loginView({providers:[]},error.message);
    else toast(error.message);
  }
}
void start();
