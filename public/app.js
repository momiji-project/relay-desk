import { $, e, icon, button, iconButton, avatar, excerpt, formatDate, formatTime } from './ui.js';

const webDemo = /^\/demo\/?$/.test(location.pathname);
const entryPath = webDemo ? '/demo' : '/';
const inviteStorage = 'towanote-pending-invite';
const inviteParameter = new URL(location.href).searchParams.get('invite');
if (/^[A-Za-z0-9_-]{32}$/.test(inviteParameter || '')) sessionStorage.setItem(inviteStorage,inviteParameter);

const state = {
  me:null, inbox:[], current:null, rows:[], pins:[], members:[], older:false, jump:false,
  modes:new Map(), sending:new Set(), generation:0, stream:null, timer:null, session:null,
  uploads:new Map(), mentions:new Map(), detailTab:'about', mediaTab:'links',
  library:new Map(), note:new Map(), tasks:new Map(), articles:new Map(), installPrompt:null
};
const currentRoom = () => state.inbox.find(room => room.id === state.current);
const emojiOptions = ['👍','✅','👏','👀','🎉'];
const avatarOptions = [
  ['sun','太陽'],['leaf','葉っぱ'],['wave','波'],['plum','花'],
  ['sky','空'],['rose','ローズ'],['amber','琥珀'],['slate','スレート']
];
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
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) {
    if (res.status === 401 && state.me) location.reload();
    throw new Error(data.error || '操作を完了できませんでした。');
  }
  return data;
}
const apiPath = path => (webDemo ? '/demo' : '')+path;
const attachmentUrl = id => apiPath('/api/attachments/'+encodeURIComponent(id));
async function uploadFile(room,file) {
  const res = await fetch(apiPath('/api/rooms/'+room+'/uploads'),{
    method:'POST',headers:{'Content-Type':file.type || 'application/octet-stream','X-File-Name':encodeURIComponent(file.name)},body:file
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'ファイルをアップロードできませんでした。');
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
  const input = $('dialog-body').querySelector('input,button,textarea,select');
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
    const comparable=({body,reply,attachments=[],mentions=[]})=>JSON.stringify({body,reply,attachments,mentions});
    if (comparable(previous) === comparable(payload)) return previous.request;
  }
  const request = crypto.randomUUID();
  sessionStorage.setItem(key,JSON.stringify({...payload,request}));
  return request;
}
function initialConversation() {
  const stored = localStorage.getItem('relay-open:'+state.me.id);
  return state.inbox.find(r=>r.id===stored)?.id || state.inbox.find(r=>r.kind==='room')?.id || state.inbox[0]?.id;
}
function setNavOpen(open) {
  $('desk').classList.toggle('nav-open',open);
  $('desk').classList.toggle('nav-collapsed',!open && !matchMedia('(max-width: 720px)').matches);
  $('show-nav').setAttribute('aria-expanded',String(open));
  if (!matchMedia('(max-width: 720px)').matches) localStorage.setItem('relay-nav-open',open?'1':'0');
}
function setDetailsOpen(open) {
  $('desk').classList.toggle('details-collapsed',!open);
  const trigger = document.querySelector('.detail-trigger');
  if (trigger) trigger.setAttribute('aria-expanded',String(open));
  localStorage.setItem('relay-details-open',open?'1':'0');
}

const loginPhrase = value => e('span',{class:'login-phrase','data-qc-phrase':''},value);

function emailLogin(workspaceCode) {
  const email = e('input',{id:'login-email',name:'email',type:'email',autocomplete:'username',maxlength:254,required:true});
  const password = e('input',{id:'login-password',name:'password',type:'password',autocomplete:'current-password',maxlength:1024,required:true});
  const errorMessage = e('p',{class:'form-error email-login-error',role:'alert',hidden:true});
  const submit = e('button',{type:'submit',class:'button primary'},'ログイン');
  const open = location.hash === '#email-login';
  const fields = e('form',{id:'email-login',class:'email-login-fields',method:'post',hidden:!open,'aria-label':'メールでログイン'},
    e('label',{for:email.id},'メールアドレス'),email,
    e('label',{for:password.id},'パスワード'),password,errorMessage,submit);
  const link = e('a',{href:'#email-login',class:'email-login-link','aria-controls':fields.id,'aria-expanded':String(open)},'メールでログインはこちら');
  link.addEventListener('click',event => {
    event.preventDefault();
    fields.hidden = false;
    link.setAttribute('aria-expanded','true');
    history.replaceState(null,'',link.hash);
    email.focus();
  });
  fields.addEventListener('submit',async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    errorMessage.hidden = true;
    try {
      await api('/api/auth/email/login','POST',{email:email.value,password:password.value,code:workspaceCode?.value});
      location.replace(entryPath);
    } catch (error) {
      errorMessage.hidden = false;
      const credentialError = 'メールアドレスまたはパスワードを確認してください。';
      if (error.message === credentialError) {
        errorMessage.replaceChildren(loginPhrase('メールアドレスまたは'),loginPhrase('パスワードを'),loginPhrase('確認してください。'));
      } else {
        errorMessage.textContent = error.message;
      }
      password.select();
      submit.disabled = false;
    }
  });
  return e('div',{class:'email-login'},link,fields);
}

function loginView(session, problem) {
  session = session || {};
  $('desk').hidden = true;
  $('login').hidden = false;
  const configuredProviders = Array.isArray(session.providers) ? session.providers : [];
  const security = e('section',{class:'login-assurance','aria-labelledby':'login-assurance-title'},
    e('span',{class:'login-assurance-icon',icon:'lock','aria-hidden':'true'}),
    e('div',{},e('h3',{id:'login-assurance-title'},'認証情報の取り扱い'),
      e('p',{},loginPhrase('認証情報は'),loginPhrase('ログイン時の本人確認に'),loginPhrase('使います。')),
      e('p',{},loginPhrase('チャットでは'),loginPhrase('ニックネームで'),loginPhrase('参加できます。'))));
  const providers = e('div',{class:'provider-buttons'});
  const form = e('div',{class:'login-form'});
  let code;
  if (session.accessCode) {
    code = e('input',{id:'entry-code',type:'password',maxlength:'200',autocomplete:'off',placeholder:'参加コード'});
    form.append(e('div',{class:'entry-code-field'},e('label',{for:'entry-code'},'参加コード'),code,
      e('span',{class:'field-hint'},'招待時に案内されたコードを入力してください。')));
  }
  for (const [value,label] of [['google','Google'],['line','LINE']]) {
    if (!configuredProviders.includes(value)) continue;
    const authButton = button(label+'でログイン',call(async () => {
      authButton.disabled = true;
      try {
        const response = await api('/auth/'+value+'/start','POST',{code:code?.value});
        window.location.assign(response.location);
      } finally { authButton.disabled = false; }
    }),{class:'button provider provider-'+value,'data-auth-provider':value});
    providers.append(authButton);
  }
  if (providers.childElementCount) form.append(providers);

  if (session.smsAvailable === true) {
    if (providers.childElementCount) form.append(e('div',{class:'provider-divider'},e('span',{},'または')));
    const phone = e('input',{id:'sms-phone',type:'tel',inputmode:'tel',autocomplete:'tel',required:true,placeholder:'090 1234 5678'});
    const otp = e('input',{id:'sms-code',type:'text',inputmode:'numeric',autocomplete:'one-time-code',required:true,maxlength:'10',placeholder:'確認コード'});
    const smsStatus = e('p',{class:'sms-status',role:'status','aria-live':'polite'});
    const smsError = e('p',{class:'form-error sms-error',role:'alert',hidden:true});
    const startButton = e('button',{class:'button sms-start',type:'submit','data-testid':'sms-start'},'SMSで確認コードを受け取る');
    const verifyButton = e('button',{class:'button sms-verify',type:'submit','data-testid':'sms-verify'},'確認してログイン');
    const resendButton = button('確認コードを再送',()=>{}, {class:'sms-resend','data-testid':'sms-resend'});
    const changeButton = button('電話番号を変更',()=>{}, {class:'sms-change'});
    const phoneStep = e('form',{class:'sms-step sms-phone-step'},
      e('label',{for:'sms-phone'},'携帯電話番号'),phone,
      e('span',{class:'field-hint'},'日本の携帯電話番号を、国内形式または +81 から入力できます。'),startButton);
    const codeStep = e('form',{class:'sms-step sms-code-step',hidden:true},
      e('label',{for:'sms-code'},'SMS確認コード'),otp,smsStatus,verifyButton,
      e('div',{class:'sms-secondary-actions'},resendButton,changeButton));
    const showSmsError = error => {
      smsError.textContent = error.message || '操作を完了できませんでした。';
      smsError.hidden = false;
    };
    const requestSms = async () => {
      smsError.hidden = true;
      const result = await api('/api/auth/sms/start','POST',{phone:phone.value,code:code?.value});
      const seconds = Number(result?.expiresIn);
      const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds/60) : 10;
      smsStatus.textContent = '入力した電話番号に確認コードを送りました。有効時間は約'+minutes+'分です。';
      phoneStep.hidden = true;
      codeStep.hidden = false;
      otp.value = '';
      queueMicrotask(() => otp.focus());
    };
    phoneStep.addEventListener('submit',async event => {
      event.preventDefault();
      startButton.disabled = true;
      try { await requestSms(); }
      catch (error) { showSmsError(error); toast(error.message); }
      finally { startButton.disabled = false; }
    });
    codeStep.addEventListener('submit',async event => {
      event.preventDefault();
      if (verifyButton.disabled) return;
      smsError.hidden = true;
      verifyButton.disabled = true;
      resendButton.disabled = true;
      changeButton.disabled = true;
      try {
        await api('/api/auth/sms/verify','POST',{code:otp.value});
        location.replace(entryPath);
      } catch (error) {
        showSmsError(error);
        otp.select();
      } finally {
        verifyButton.disabled = false;
        resendButton.disabled = false;
        changeButton.disabled = false;
      }
    });
    resendButton.addEventListener('click',async () => {
      resendButton.disabled = true;
      verifyButton.disabled = true;
      changeButton.disabled = true;
      smsError.hidden = true;
      try {
        await requestSms();
        smsStatus.textContent = '入力した電話番号に確認コードを再送しました。';
      } catch (error) { showSmsError(error); }
      finally {
        resendButton.disabled = false;
        verifyButton.disabled = false;
        changeButton.disabled = false;
      }
    });
    changeButton.addEventListener('click',() => {
      codeStep.hidden = true;
      phoneStep.hidden = false;
      smsError.hidden = true;
      queueMicrotask(() => phone.focus());
    });
    form.append(e('section',{class:'sms-auth','aria-labelledby':'sms-auth-title'},
      e('div',{class:'sms-heading'},e('span',{class:'sms-mark','aria-hidden':'true'},'SMS'),e('div',{},
        e('h3',{id:'sms-auth-title'},'電話番号でログイン'),e('p',{},'登録とログインのどちらも同じ手順です。'))),
      e('p',{class:'sms-privacy'},'入力した電話番号は、ログイン用確認コードの送信にだけ使用します。',
        e('a',{href:'/privacy'},'プライバシーポリシー'),' と ',e('a',{href:'/terms'},'利用ルール'),' を確認できます。'),
      smsError,phoneStep,codeStep));
  }

  if (session.emailAvailable === true) form.append(emailLogin(code));
  if (!configuredProviders.length && !session.emailAvailable && !session.smsAvailable && !session.demo) {
    form.append(e('p',{class:'empty-note auth-unavailable',role:'status'},'ログインは準備中です。'));
  }
  if (problem) form.prepend(e('p',{role:'alert',class:'form-error'},problem));
  const local = e('div',{class:'demo-start'});
  if (session.demo) {
    for (const [id,label] of [['aki','秋山 玲奈'],['nao','田中 直樹'],['mina','佐藤 美咲']]) {
      local.append(button(label,call(async () => {
        await api('/api/demo','POST',{id});
        location.replace(entryPath);
      }),{class:'button demo-user','aria-label':label+'で体験','data-testid':'demo-user-'+id}));
    }
    form.append(e('section',{class:'login-demo'},
      e('b',{},webDemo?'公開体験版':'ローカル体験'),
      e('p',{},webDemo?'このブラウザ専用のサンプル会話です。セッションは1時間で終了します。':
        '別のブラウザやシークレットウィンドウで別の人を選ぶと、リアルタイムの会話を試せます。'),local));
  }
  $('login').replaceChildren(
    e('main',{class:'login-main'},e('div',{class:'login-card'},
      e('h1',{},session.demo?'TowaNoteを体験':'TowaNoteにログイン'),
      !session.demo&&e('p',{class:'login-description'},loginPhrase('初回ログイン後に'),loginPhrase('プロフィールを設定できます。')),
      form,!session.demo&&security,
      e('p',{class:'legal-links'},e('a',{href:'/terms'},'利用ルール'),
        e('a',{href:'/privacy'},'プライバシーポリシー')))),
    e('section',{class:'login-intro'},
      e('a',{class:'login-brand',href:entryPath,'aria-label':'TowaNote トップ'},
        e('img',{class:'login-brand-icon',src:'/icons/icon-512.png',alt:'',width:'56',height:'56'}),
        e('span',{},'TowaNote')),
      e('p',{class:'login-lead'},'招待制のコミュニティチャット'),
      e('div',{class:'login-features','aria-label':'TowaNoteの主な機能'},
        e('div',{class:'login-feature'},e('span',{class:'login-feature-icon',icon:'link'}),'リンク・QR招待'),
        e('div',{class:'login-feature'},e('span',{class:'login-feature-icon',icon:'lock'}),'非公開の1対1チャット'),
        e('div',{class:'login-feature'},e('span',{class:'login-feature-icon',icon:'note'}),'ノートとタスク'),
        e('div',{class:'login-feature'},e('span',{class:'login-feature-icon',icon:'bell'}),'端末への通知')))
  );
}

function avatarPicker(profile, onChange) {
  const host = e('div',{class:'avatar-picker',role:'radiogroup','aria-label':'アバター'});
  for (const [index,[id,label]] of avatarOptions.entries()) {
    const selected = profile.avatar === id || (!profile.avatar && index===0);
    const pick = button('',() => {
      profile.avatar = id;
      for (const item of host.children) item.setAttribute('aria-checked','false');
      pick.setAttribute('aria-checked','true');
      onChange?.(profile);
    },{class:'avatar-choice avatar-'+id+(selected?' selected':''),role:'radio','aria-checked':String(selected),'aria-label':label+'のアバター'});
    pick.append(avatar({name:label,avatar:id,color:index%6},'small',true));
    host.append(pick);
  }
  return host;
}

function nicknameOnboarding() {
  return new Promise(resolve => {
    const dialog = $('onboarding');
    const profile = {name:state.me.name === 'メンバー' ? '' : state.me.name,color:state.me.color || 0,avatar:state.me.avatar || 'leaf'};
    const name = e('input',{id:'nickname',maxlength:40,required:true,autocomplete:'nickname',placeholder:'例：あき、れいな'});
    name.value = profile.name;
    const preview = e('div',{class:'onboarding-preview'},avatar(profile,'large'),e('div',{},e('b',{},profile.name || 'ニックネーム'),e('small',{},'ほかのメンバーにはこのように見えます')));
    const updatePreview = () => {
      profile.name = name.value.trim();
      preview.replaceChildren(avatar(profile,'large'),e('div',{},e('b',{},profile.name || 'ニックネーム'),e('small',{},'ほかのメンバーにはこのように見えます')));
    };
    name.addEventListener('input',updatePreview);
    const submit = e('button',{class:'button primary wide',type:'submit'},'この名前ではじめる');
    const form = e('form',{class:'onboarding-card'},
      e('div',{class:'onboarding-mark'},e('span',{class:'brand-mark','aria-hidden':'true'})),
      e('p',{class:'eyebrow'},'WELCOME'),e('h1',{id:'onboarding-title'},'ここで呼ばれる名前を決めましょう'),
      e('p',{class:'form-copy'},'サインイン情報とは別に、コミュニティで表示するニックネームとアバターを選べます。'),
      preview,e('label',{for:'nickname'},'ニックネーム'),name,e('span',{class:'field-hint'},'本名でなくても大丈夫です。あとから変更できます。'),
      e('fieldset',{class:'avatar-field'},e('legend',{},'アバター'),avatarPicker(profile,updatePreview)),submit);
    form.addEventListener('submit',call(async event => {
      event.preventDefault();
      const nickname = name.value.trim();
      if (!nickname) { name.focus(); return; }
      submit.disabled = true;
      try {
        const result = await api('/api/profile','PATCH',{name:nickname,avatar:profile.avatar,shareReads:!!state.me.shareReads});
        Object.assign(state.me,profile,result);
        dialog.close();
        resolve();
      } finally { submit.disabled = false; }
    }));
    dialog.addEventListener('cancel',event => event.preventDefault(),{once:true});
    $('onboarding-body').replaceChildren(form);
    dialog.showModal();
    queueMicrotask(() => name.focus());
  });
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
  const description = room.kind==='room' ? (room.description || '参加メンバーが会話できるルーム') :
    room.official ? '選んだ運営アカウントの担当者が対応します。' : 'あなたと '+room.title+' さんの会話';
  const buttons = e('div',{class:'header-actions'},
    iconButton(room.favorite?'お気に入りを解除':'お気に入りに追加','star',call(() => preferences({favorite:!room.favorite})),{'aria-pressed':!!room.favorite+'',class:'icon outlined'}),
    iconButton(room.muted?'通知ミュートを解除':'通知をミュート',room.muted?'mute':'bell',call(() => preferences({muted:!room.muted})),{'aria-pressed':!!room.muted+'',class:'icon outlined'}),
    iconButton('会話サイドパネルを開閉','panel',() => setDetailsOpen($('desk').classList.contains('details-collapsed')),
      {class:'icon outlined detail-trigger','aria-controls':'details','aria-expanded':String(!$('desk').classList.contains('details-collapsed'))}));
  $('conversation-head').replaceChildren(headingSymbol(room,true),
    e('div',{class:'conversation-titles'},e('span',{class:'conversation-kind'},room.kind==='room'?'グループチャット':room.official?'運営への問い合わせ':'ダイレクトメッセージ'),e('h1',{},room.title),e('p',{},description)),buttons);
}

function renderAnnouncement() {
  const host = $('announcement');
  const latest = state.pins.at(-1);
  host.hidden = !latest;
  if (!latest) { host.replaceChildren(); return; }
  const children=[e('span',{class:'announcement-icon',icon:'sparkles'}),
    button('',call(() => selectRoom(latest.room,latest.id)),{class:'announcement-copy','aria-label':'アナウンスへ移動'})];
  if (state.pins.length>1) children.push(button(state.pins.length+'件',() => showMessageList('アナウンス',state.pins),{class:'announcement-count'}));
  host.replaceChildren(...children);
  const copy = host.querySelector('.announcement-copy');
  copy.append(e('b',{},'アナウンス'),e('span',{},excerpt(latest.body,110)));
}

async function preferences(values) {
  if (!state.current) return;
  await api('/api/rooms/'+state.current+'/preferences','PATCH',values);
  await updateInbox();
  renderHeader();
  renderDetails();
}
function detailTabs() {
  const tabs = [['about','概要','info'],['shared','共有','image'],['articles','作品','external'],['note','ノート','note'],['tasks','タスク','tasks']];
  const select = id => {
    state.detailTab = id;
    renderDetails();
    if (id==='tasks' && state.tasks.get(state.current)?.items) void loadTasks(state.current);
  };
  const host=e('div',{class:'detail-tabs',role:'tablist','aria-label':'会話の情報'},...tabs.map(([id,label,svg]) =>
    button(label,() => select(id),{icon:svg,class:'detail-tab'+(state.detailTab===id?' active':''),role:'tab','data-tab':id,tabindex:state.detailTab===id?'0':'-1','aria-selected':String(state.detailTab===id)})));
  bindTabKeys(host,tabs.map(item=>item[0]),select);
  return host;
}
function bindTabKeys(host,ids,activate) {
  host.addEventListener('keydown',event=>{
    const current=ids.indexOf(event.target.dataset.tab);
    if (current<0) return;
    let next;
    if (event.key==='ArrowRight') next=(current+1)%ids.length;
    else if (event.key==='ArrowLeft') next=(current-1+ids.length)%ids.length;
    else if (event.key==='Home') next=0;
    else if (event.key==='End') next=ids.length-1;
    else return;
    event.preventDefault(); activate(ids[next]);
    queueMicrotask(()=>document.querySelector('[data-tab="'+ids[next]+'"]')?.focus());
  });
}
function detailsAbout(room) {
  const type = room.kind==='room' ? 'グループチャット' : room.official ? '運営への問い合わせ' : 'ダイレクトメッセージ';
  const description = room.kind==='room' ? (room.description || '参加したメンバーが一緒に話せるルームです。') :
    room.official ? '選択した運営アカウントの担当者と、この利用者だけに表示されます。' : 'この会話は参加者2人だけに表示されます。';
  const memberList = state.members.slice(0,8).map(person => e('li',{},avatar(person,'small'),
    button(person.name,call(() => startDirect(person.id)),{class:'person-link',disabled:person.id===state.me.id}),
    person.owner ? e('small',{class:'member-role'},'管理者') : null));
  const memberPanel = e('section',{class:'details-section'},
    e('div',{class:'details-sub'},e('h3',{icon:'users'},'メンバー'),e('span',{},String(room.members))),
    e('ul',{class:'members'},...memberList));
  if (room.members>8) memberPanel.append(button('すべてのメンバー',() => openDialog('メンバー',e('ul',{class:'members'},...state.members.map(person =>
    e('li',{},avatar(person,'small'),button(person.name,call(async () => { closeDialog(); await startDirect(person.id); }),{class:'person-link',disabled:person.id===state.me.id}),person.owner ? e('small',{class:'member-role'},'管理者') : null)))),{class:'text-button'}));
  const pinPanel = e('section',{class:'details-section'},e('div',{class:'details-sub'},e('h3',{icon:'sparkles'},'アナウンス'),e('span',{},String(state.pins.length))));
  for (const pin of state.pins.slice(-3).reverse()) {
    const card = button('',call(() => selectRoom(pin.room,pin.id)),{class:'pin-card'});
    card.append(e('span',{class:'pin-name'},pin.name),e('span',{},excerpt(pin.body,78)));
    pinPanel.append(card);
  }
  if (!state.pins.length) pinPanel.append(empty('アナウンスはまだありません'));
  const invite = room.kind==='room' && room.owner===state.me.id ?
    button('招待URLと参加設定',call(() => roomAccessDialog(room)),{class:'button wide',icon:'link'}) : null;
  const leave = room.kind==='room' && room.owner!==state.me.id ? button('このルームから退出',() => {
    confirmDialog('ルームから退出しますか？','再参加するまで、会話履歴や新しいメッセージは表示されません。','退出する',async () => {
      await api('/api/rooms/'+room.id+'/leave','POST'); await updateInbox(); await selectRoom(initialConversation());
    });
  },{class:'text-button subtle-action'}) : null;
  return e('div',{class:'details-pane',role:'tabpanel'},
    e('div',{class:'details-main'},e('span',{class:'room-kind',icon:room.kind==='room'?'hash':'lock'},type),e('h3',{},room.title),e('p',{},description)),invite,pinPanel,memberPanel,leave);
}
function libraryKey(room,kind) { return room+':'+kind; }
function libraryItem(item,kind) {
  if (kind==='links') {
    let host = '';
    try { host = new URL(item.url).hostname; } catch {}
    return e('a',{class:'library-item link-item',href:item.url,target:'_blank',rel:'noreferrer'},e('span',{class:'library-icon',icon:'link'}),
      e('span',{class:'library-copy'},e('b',{},excerpt(item.url,68)),e('small',{},host+' · '+formatDate(item.at))),e('span',{icon:'external'}));
  }
  const image = kind==='images' || item.type?.startsWith('image/');
  const video = kind==='videos' || item.type?.startsWith('video/');
  return e('a',{class:'library-item '+(image?'image-item':'file-item'),href:attachmentUrl(item.id),target:'_blank',rel:'noreferrer'},
    image ? e('img',{src:attachmentUrl(item.id),alt:'',loading:'lazy'}) : e('span',{class:'library-icon',icon:video?'video':'file'}),
    e('span',{class:'library-copy'},e('b',{},item.name || 'ファイル'),e('small',{},formatBytes(item.size)+' · '+formatDate(item.at))),e('span',{icon:'download'}));
}
function formatBytes(size=0) { return size<1024 ? size+' B' : size<1048576 ? Math.round(size/1024)+' KB' : (size/1048576).toFixed(1)+' MB'; }
function detailsShared(room) {
  const kinds = [['links','リンク','link'],['images','画像','image'],['videos','動画','video'],['files','ファイル','file']];
  const record = state.library.get(libraryKey(room.id,state.mediaTab));
  const attachmentKind=state.mediaTab!=='links';
  let nodes;
  if (attachmentKind && !state.session?.attachmentsEnabled) nodes=[e('div',{class:'empty-panel'},e('span',{icon:'paperclip'}),e('b',{},'添付の接続準備中'),e('p',{},'メッセージとリンクは通常どおり利用できます。'))];
  else if (record?.error) nodes=[e('div',{class:'empty-panel'},e('b',{},'共有履歴を読み込めませんでした'),button('もう一度試す',call(()=>loadLibrary(room.id,state.mediaTab)),{class:'button'}))];
  else if (!record || record.loading) nodes=[empty('共有履歴を読み込んでいます…')];
  else if (!record.items.length) nodes=[empty(state.mediaTab==='links'?'共有されたリンクはまだありません。':'共有された項目はまだありません。')];
  else nodes=record.items.map(item=>libraryItem(item,state.mediaTab));
  const list = e('div',{class:'library-list','aria-live':'polite'},...nodes);
  if (record?.next) list.append(button('さらに読み込む',call(() => loadLibrary(room.id,state.mediaTab,record.next)),{class:'button library-more'}));
  queueMicrotask(() => { if (!record && (!attachmentKind || state.session?.attachmentsEnabled)) void loadLibrary(room.id,state.mediaTab); });
  const tabs=e('div',{class:'media-tabs',role:'tablist','aria-label':'共有履歴'},...kinds.map(([id,label,svg]) =>
    button(label,() => { state.mediaTab=id; renderDetails(); },{icon:svg,class:'media-tab'+(state.mediaTab===id?' active':''),role:'tab','data-tab':id,tabindex:state.mediaTab===id?'0':'-1','aria-selected':String(state.mediaTab===id)})));
  bindTabKeys(tabs,kinds.map(item=>item[0]),id=>{state.mediaTab=id;renderDetails();});
  return e('div',{class:'details-pane',role:'tabpanel'},tabs,list);
}
async function loadLibrary(room,kind,before) {
  const key = libraryKey(room,kind);
  const previous = state.library.get(key) || {items:[]};
  state.library.set(key,{...previous,loading:true,error:null}); renderDetails();
  try {
    const data = await api('/api/rooms/'+room+'/library?kind='+kind+(before?'&before='+encodeURIComponent(before):''));
    if (room!==state.current) return;
    state.library.set(key,{items:before?[...previous.items,...data.items]:data.items,next:data.next,loading:false});
  } catch (error) { state.library.set(key,{...previous,loading:false,error:error.message}); }
  renderDetails();
}
function detailsNote(room) {
  const record = state.note.get(room.id);
  if (!record) queueMicrotask(() => void loadNote(room.id));
  const ready = !!record && !record.loading && !record.error;
  const body = e('textarea',{class:'note-editor',rows:14,maxlength:3000,disabled:!ready,'aria-label':'自分だけのノート',
    placeholder:ready?'自分だけに表示されるメモを書けます。':'ノートを読み込んでいます…'});
  body.value = record?.body || '';
  const save = button('ノートを保存',call(async () => {
    save.disabled=true;
    try { const result=await api('/api/rooms/'+room.id+'/note','PATCH',{body:body.value}); state.note.set(room.id,result); toast('ノートを保存しました。'); }
    finally { save.disabled=false; }
  }),{class:'button primary wide',disabled:!ready});
  const content = record?.error
    ? [e('div',{class:'empty-panel'},e('b',{},'ノートを読み込めませんでした'),button('もう一度試す',()=>void loadNote(room.id)))]
    : [body,save];
  return e('div',{class:'details-pane note-pane',role:'tabpanel'},e('p',{class:'pane-intro'},'このノートは自分だけに表示されます。会話を見ながら、覚えておきたいことを整理できます。'),...content);
}
async function loadNote(room) {
  if (state.note.get(room)?.loading) return;
  state.note.set(room,{loading:true});
  try { state.note.set(room,await api('/api/rooms/'+room+'/note')); }
  catch { state.note.set(room,{error:true}); }
  if (room===state.current && state.detailTab==='note') renderDetails();
}
function detailsTasks(room) {
  const record = state.tasks.get(room.id);
  if (!record) queueMicrotask(() => void loadTasks(room.id));
  const ready = Array.isArray(record?.items);
  const input = e('input',{type:'text',maxlength:100,placeholder:'新しいタスク','aria-label':'新しいタスク',disabled:!ready});
  const add = e('button',{class:'button primary',type:'submit',disabled:!ready},'追加');
  const form = e('form',{class:'task-form'},input,add);
  form.addEventListener('submit',call(async event => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title || add.disabled) return;
    add.disabled = true;
    input.disabled = true;
    try {
      await api('/api/rooms/'+room.id+'/tasks','POST',{title});
      input.value = '';
      await loadTasks(room.id);
    } finally {
      add.disabled = false;
      input.disabled = false;
    }
  }));
  const list = e('div',{class:'task-list','aria-live':'polite'},...taskRows(room.id,record));
  return e('div',{class:'details-pane',role:'tabpanel'},e('p',{class:'pane-intro'},'会話から生まれた「あとでやる」を、みんなで確認できます。'),form,list);
}
function taskRows(room,record) {
  return record?.items?.map(task => {
    const check=e('input',{type:'checkbox','aria-label':task.title,checked:!!task.done});
    check.checked=!!task.done;
    check.addEventListener('change',call(async () => {
      check.disabled = true;
      try {
        const {task:updated} = await api('/api/rooms/'+room+'/tasks/'+task.id,'PATCH',{done:check.checked});
        Object.assign(task,updated);
        check.closest('label').classList.toggle('done',task.done);
        await loadTasks(room);
      } finally {
        check.checked = !!task.done;
        check.disabled = false;
      }
    }));
    return e('label',{class:'task-row'+(task.done?' done':'')},check,e('span',{},task.title));
  }) || [record?.error
    ? e('div',{class:'empty-panel'},e('b',{},'タスクを読み込めませんでした'),button('もう一度試す',()=>void loadTasks(room)))
    : empty('タスクを読み込んでいます…')];
}
async function loadTasks(room) {
  const previous = state.tasks.get(room);
  const pending = {...previous,loading:true};
  state.tasks.set(room,pending);
  let record;
  try { record = await api('/api/rooms/'+room+'/tasks'); }
  catch { record = previous?.items ? {items:previous.items} : {error:true}; }
  if (state.tasks.get(room)!==pending) return;
  state.tasks.set(room,record);
  if (room!==state.current || state.detailTab!=='tasks') return;
  if (!previous?.items) renderDetails();
  else if (JSON.stringify(previous.items)!==JSON.stringify(record.items)) {
    $('details').querySelector('.task-list')?.replaceChildren(...taskRows(room,record));
  }
}
function detailsArticles(room) {
  const record=state.articles.get(room.id);
  if (!record) queueMicrotask(()=>void loadArticles(room.id));
  const articleRows=record?.items?.map(item=>{
    const link=e('a',{class:'article-card',href:item.url,target:'_blank',rel:'noopener noreferrer'},e('span',{class:'article-provider'},item.provider || '外部サイト'),e('b',{},item.title),e('small',{},item.preview?'体験用・決済なし':'販売サイトで見る'),e('span',{icon:'external'}));
    const row=e('div',{class:'article-row'},link);
    if (record.canManage && !item.preview) row.append(button('案内から削除',call(async()=>{await api('/api/rooms/'+room.id+'/articles/'+item.id,'PATCH',{remove:true});record.items=record.items.filter(article=>article.id!==item.id);renderDetails();}),{class:'article-remove'}));
    return row;
  }) || [empty('作品案内を読み込んでいます…')];
  const list=e('div',{class:'article-list'},...articleRows);
  if (record?.canManage) {
    const title=e('input',{maxlength:100,required:true,placeholder:'作品タイトル','aria-label':'作品タイトル'});
    const url=e('input',{type:'url',required:true,placeholder:'https://…','aria-label':'作品URL'});
    const form=e('form',{class:'article-form'},e('h3',{},'作品案内を追加'),title,url,e('button',{class:'button primary',type:'submit'},'追加'));
    form.addEventListener('submit',call(async event=>{event.preventDefault();const {article}=await api('/api/rooms/'+room.id+'/articles','POST',{title:title.value.trim(),url:url.value.trim()});record.items.push(article);renderDetails();toast('作品案内を追加しました。');}));
    list.append(form);
  }
  return e('div',{class:'details-pane',role:'tabpanel'},e('p',{class:'pane-intro'},'外部の作品ページを案内します。購入や決済はリンク先のサービスで行われ、この体験版では決済されません。'),list);
}
async function loadArticles(room) {
  try { state.articles.set(room,await api('/api/rooms/'+room+'/articles')); }
  catch { state.articles.set(room,{items:[],canManage:false}); }
  if (room===state.current && state.detailTab==='articles') renderDetails();
}
function renderDetails() {
  const room=currentRoom();
  if (!room) { $('details').replaceChildren(); return; }
  const body=state.detailTab==='shared'?detailsShared(room):state.detailTab==='articles'?detailsArticles(room):state.detailTab==='note'?detailsNote(room):state.detailTab==='tasks'?detailsTasks(room):detailsAbout(room);
  $('details').replaceChildren(e('div',{class:'details-title'},e('h2',{},'ルームの情報'),iconButton('サイドパネルを閉じる','x',()=>setDetailsOpen(false),{class:'icon detail-close'})),detailTabs(),body);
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
        if (!room.joined && room.locked) {
          closeDialog();
          return roomJoinDialog(room,'/api/rooms/'+room.id+'/join');
        }
        if (!room.joined) await api('/api/rooms/'+room.id+'/join','POST');
        closeDialog(); await updateInbox(); await selectRoom(room.id);
      }),{class:room.joined?'button small-button':'button primary small-button','aria-label':room.title+'を'+(room.joined?'開く':'選んで参加する')});
      return e('div',{class:'result room-result'},e('span',{class:'workspace-icon',icon:'hash'}),
        e('div',{class:'result-content'},e('b',{},room.title),e('span',{},room.description || 'グループチャット'),
          e('small',{},room.members+'人が参加'+(room.locked?' · パスワード制':''))),choose);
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
  const access = e('select',{id:'room-access','aria-label':'参加方法'},
    e('option',{value:'open'},'誰でも参加できる'),
    e('option',{value:'password'},'パスワードを知っている人だけ'));
  const password = e('input',{id:'room-password',type:'password',minlength:8,maxlength:72,
    autocomplete:'new-password',placeholder:'8〜72文字',disabled:true});
  access.addEventListener('change',()=>{
    password.disabled=access.value!=='password'; password.required=!password.disabled;
    if (!password.disabled) password.focus();
  });
  const submit = e('button',{class:'button primary',type:'submit'},'グループを作成');
  const form = e('form',{class:'stack'},e('label',{for:'room-name'},'ルーム名'),title,
    e('label',{for:'room-description'},'ルームの説明（任意）'),desc,
    e('label',{for:'room-access'},'参加方法'),access,
    e('label',{for:'room-password'},'参加パスワード'),password,
    e('p',{class:'form-note',icon:'info'},'作成後に招待URLとQRコードを発行できます。パスワードはURLに含まれません。'),
    e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const payload={title:title.value,description:desc.value,access:access.value};
      if (access.value==='password') payload.password=password.value;
      const {room} = await api('/api/rooms','POST',payload);
      closeDialog();
      await updateInbox();
      await selectRoom(room);
      toast('グループチャットを作成しました。');
    } finally { submit.disabled = false; }
  }));
  openDialog('グループチャットを作成',form);
}

function roomJoinDialog(room,endpoint,token) {
  const password=e('input',{type:'password',required:true,minlength:8,maxlength:72,
    autocomplete:'current-password',placeholder:'ルームのパスワード','aria-label':'ルームのパスワード'});
  const submit=e('button',{class:'button primary',type:'submit'},'参加する');
  const form=e('form',{class:'stack'},
    e('p',{class:'form-copy'},room.title+'はパスワード付きのグループです。'),
    e('label',{},'参加パスワード'),password,e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event=>{
    event.preventDefault(); submit.disabled=true;
    try {
      const {room:id}=await api(endpoint,'POST',{password:password.value});
      if (token) sessionStorage.removeItem(inviteStorage);
      history.replaceState(null,'',entryPath);
      closeDialog(); await updateInbox(); await selectRoom(id);
      toast('グループに参加しました。');
    } finally { submit.disabled=false; }
  }));
  openDialog('グループに参加',form);
}

async function roomAccessDialog(room) {
  openDialog('招待URLと参加設定',empty('招待設定を読み込んでいます…'));
  let access=await api('/api/rooms/'+room.id+'/access');
  if (!$('dialog').open) return;
  const link=e('input',{class:'invite-url',readonly:true,'aria-label':'招待URL'});
  const qr=e('img',{class:'invite-qr',alt:'このグループの招待QRコード'});
  const updateInvitation=()=>{
    link.value=access.inviteUrl;
    qr.src=apiPath(access.qrUrl)+'?v='+encodeURIComponent(access.updated);
  };
  const copy=button('URLをコピー',call(async()=>{
    try { await navigator.clipboard.writeText(link.value); }
    catch { link.select(); document.execCommand('copy'); }
    toast('招待URLをコピーしました。');
  }),{class:'button'});
  const mode=e('select',{'aria-label':'参加方法'},
    e('option',{value:'open'},'誰でも参加できる'),
    e('option',{value:'password'},'パスワードを知っている人だけ'));
  mode.value=access.mode;
  const password=e('input',{type:'password',minlength:8,maxlength:72,autocomplete:'new-password',
    placeholder:access.locked?'変更する場合だけ入力':'8〜72文字','aria-label':'新しい参加パスワード'});
  password.disabled=mode.value!=='password';
  password.required=mode.value==='password' && !access.locked;
  mode.addEventListener('change',()=>{
    password.disabled=mode.value!=='password';
    password.required=mode.value==='password' && !access.locked;
    if(!password.disabled) password.focus();
  });
  const save=e('button',{class:'button primary',type:'submit'},'参加設定を保存');
  const form=e('form',{class:'stack'},e('label',{},'参加方法'),mode,e('label',{},'参加パスワード'),password,
    e('p',{class:'form-note',icon:'lock'},'現在のパスワードを表示することはできません。新しいパスワードを入力すると更新されます。'),
    e('div',{class:'form-actions'},save));
  form.addEventListener('submit',call(async event=>{
    event.preventDefault(); save.disabled=true;
    try {
      const payload={access:mode.value};
      if (password.value) payload.password=password.value;
      access=await api('/api/rooms/'+room.id+'/access','PATCH',payload);
      password.value=''; updateInvitation(); toast('参加設定を保存しました。');
    } finally { save.disabled=false; }
  }));
  const rotate=button('招待URLを再発行',()=>confirmDialog('招待URLを再発行しますか？',
    '現在の招待URLとQRコードは使えなくなります。参加済みのメンバーには影響しません。','再発行する',async()=>{
      await api('/api/rooms/'+room.id+'/access','PATCH',{access:mode.value,rotate:true});
      toast('招待URLを再発行しました。ルーム情報から新しいURLを確認できます。');
    }),{class:'text-button subtle-action'});
  $('dialog-body').replaceChildren(e('div',{class:'invite-panel'},e('p',{class:'form-copy'},'URLまたはQRコードを共有すると、このグループへ直接案内できます。'),
    qr,e('div',{class:'invite-copy'},link,copy),form,rotate));
  updateInvitation();
}

async function pendingInvitation() {
  const token=sessionStorage.getItem(inviteStorage);
  if (!/^[A-Za-z0-9_-]{32}$/.test(token || '')) return;
  let room;
  try { room=await api('/api/invites/'+token); }
  catch (error) {
    sessionStorage.removeItem(inviteStorage);
    history.replaceState(null,'',entryPath);
    toast(error.message); return;
  }
  if (room.joined) {
    sessionStorage.removeItem(inviteStorage); history.replaceState(null,'',entryPath);
    await updateInbox(); await selectRoom(room.room); return;
  }
  if (room.locked) return roomJoinDialog(room,'/api/invites/'+token+'/join',token);
  const join=button('このグループに参加',call(async()=>{
    const {room:id}=await api('/api/invites/'+token+'/join','POST',{});
    sessionStorage.removeItem(inviteStorage); history.replaceState(null,'',entryPath);
    closeDialog(); await updateInbox(); await selectRoom(id); toast('グループに参加しました。');
  }),{class:'button primary'});
  openDialog('グループへの招待',e('div',{class:'invite-preview'},e('span',{class:'workspace-icon',icon:'hash'}),
    e('h3',{},room.title),e('p',{},room.description || 'グループチャット'),e('small',{},room.members+'人が参加'),join));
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
async function accountDialog() {
  openDialog('プロフィールと設定',empty('設定を読み込んでいます…'));
  const [profile,contact,notifications] = await Promise.all([
    api('/api/profile').catch(() => ({...state.me})),
    api('/api/contact').catch(() => ({email:'',verified:false,outage:false,updates:false,deliveryAvailable:false})),
    api('/api/notifications').catch(() => ({mode:'off',push:{available:false},email:{available:false,verified:false}}))
  ]);
  if (!$('dialog').open) return;
  const draft={...profile};
  const name=e('input',{id:'profile-name',maxlength:40,required:true,autocomplete:'nickname'}); name.value=profile.name || '';
  const preview=e('div',{class:'profile-preview'},avatar(draft,'large'),e('div',{},e('b',{},draft.name),e('small',{},'コミュニティで表示されるプロフィール')));
  const redraw=()=>preview.replaceChildren(avatar(draft,'large'),e('div',{},e('b',{},name.value.trim()||'ニックネーム'),e('small',{},'コミュニティで表示されるプロフィール')));
  name.addEventListener('input',redraw);
  const reads=e('input',{type:'checkbox'}); reads.checked=!!profile.shareReads;
  const profileSubmit=e('button',{class:'button primary',type:'submit'},'プロフィールを保存');
  const profileForm=e('form',{class:'settings-section stack'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'user'}),e('div',{},e('h3',{},'プロフィール'),e('p',{},'サインイン情報とは別に、ここで見せる姿を選べます。'))),
    preview,e('label',{for:'profile-name'},'ニックネーム'),name,e('fieldset',{class:'avatar-field'},e('legend',{},'アバター'),avatarPicker(draft,redraw)),
    e('label',{class:'switch-row'},reads,e('span',{},e('b',{},'既読を共有する'),e('small',{},'相手も同意している場合だけ、プライバシーに配慮した既読情報が表示されます。'))),
    e('div',{class:'form-actions'},profileSubmit));
  profileForm.addEventListener('submit',call(async event=>{
    event.preventDefault(); profileSubmit.disabled=true;
    try {
      const updated=await api('/api/profile','PATCH',{name:name.value.trim(),avatar:draft.avatar,shareReads:reads.checked});
      Object.assign(state.me,updated); $('account').replaceChildren(avatar(state.me,'small',true)); await refresh(); toast('プロフィールを保存しました。');
    } finally { profileSubmit.disabled=false; }
  }));

  const email=e('input',{id:'contact-email',type:'email',autocomplete:'email',placeholder:'name@example.com'}); email.value=contact.email || '';
  const status=e('span',{class:'verification-status '+(contact.verified?'verified':'')},contact.verified?'認証済み':'未認証');
  const outage=e('input',{type:'checkbox'}); outage.checked=!!contact.outage;
  const updates=e('input',{type:'checkbox'}); updates.checked=!!contact.updates;
  const verify=button(contact.verified?'メールアドレスを変更':'認証メールを送る',call(async()=>{
    verify.disabled=true;
    try {
      const result=await api('/api/contact/verify-start','POST',{email:email.value.trim()});
      if (result.verified) { toast('メールアドレスを確認しました。'); await accountDialog(); return; }
      verificationCodeDialog(email.value.trim());
    } finally { verify.disabled=false; }
  }),{class:'button'});
  const contactSave=button('受け取り方を保存',call(async()=>{
    contactSave.disabled=true;
    try { await api('/api/contact','PATCH',{outage:outage.checked,updates:updates.checked}); toast('連絡設定を保存しました。'); }
    finally { contactSave.disabled=false; }
  }),{class:'button primary',disabled:!contact.verified});
  const contactSection=e('section',{class:'settings-section stack'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'bell'}),e('div',{},e('h3',{},'大切な連絡'),e('p',{},'障害情報と運営からのお知らせは、別々に選べます。'))),
    e('div',{class:'field-status'},e('label',{for:'contact-email'},'認証用メールアドレス'),status),email,verify,
    e('label',{class:'switch-row'},outage,e('span',{},e('b',{},'障害・メンテナンスの連絡'),e('small',{},'サービスが使えないときに限って送ります。'))),
    e('label',{class:'switch-row'},updates,e('span',{},e('b',{},'運営からの新着情報'),e('small',{},'新機能やコミュニティ便り。希望した場合だけ送ります。'))),
    e('p',{class:'privacy-note',icon:'lock'},'チャット本文はメールや端末の通知プレビューに表示しません。'),
    e('div',{class:'form-actions'},contactSave));
  if (!contact.deliveryAvailable && !contact.verified) contactSection.append(e('p',{class:'form-note'},'メール配信は現在準備中です。アドレスを認証しておくと、利用可能になったときに選べます。'));
  const noticeSection=notificationSection(notifications);
  const installSection=e('section',{class:'settings-section install-settings'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'download'}),e('div',{},e('h3',{},'ホーム画面から開く'),e('p',{},'ブラウザ版をアプリのようにすぐ開けます。'))),button('ホーム画面への追加方法',installDialog,{class:'button'}));
  const signout=e('div',{class:'sign-out'},button('サインアウト',call(async()=>{
    await removePushSubscription();
    await api('/api/logout','POST');
    const prefixes=['relay-draft:','relay-send:'].map(prefix=>prefix+state.me.id+':');
    for (const key of Object.keys(sessionStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))) sessionStorage.removeItem(key);
    location.replace(entryPath);
  }),{icon:'logout'}));
  $('dialog-body').replaceChildren(profileForm,contactSection,noticeSection,installSection,signout);
  name.focus();
}
function notificationSection(settings) {
  const group=e('div',{class:'notice-modes',role:'radiogroup','aria-label':'通知の受け取り方'});
  const options=[
    ['push','端末で受け取る','ブラウザやホーム画面に新着だけを知らせます。',!!settings.push?.available],
    ['email','メールで受け取る','認証済みメールアドレスへ新着を知らせます。',!!settings.email?.available && !!settings.email?.verified],
    ['off','通知しない','TowaNoteを開いたときだけ新着を確認します。',true]
  ];
  for (const [value,label,copy,available] of options) {
    const radio=e('input',{type:'radio',name:'notice-mode',value,disabled:!available}); radio.checked=settings.mode===value;
    group.append(e('label',{class:'notice-mode'+(!available?' disabled':'')},radio,e('span',{},e('b',{},label),e('small',{},available?copy:(value==='email'?'メール認証後に選べます。':'この端末では利用できません。')))));
  }
  const save=button('通知設定を保存',call(async()=>{
    const mode=group.querySelector('input:checked')?.value || 'off'; save.disabled=true;
    try {
      if (mode==='push') await enablePushSubscription(settings.push.publicKey);
      else await removePushSubscription();
      await api('/api/notifications','PATCH',{mode}); toast('通知設定を保存しました。');
    } finally { save.disabled=false; }
  }),{class:'button primary'});
  return e('section',{class:'settings-section stack'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'bell'}),e('div',{},e('h3',{},'新着メッセージの通知'),e('p',{},'1対1の新着と自分宛てのメンションを、端末またはメールで受け取れます。'))),group,e('p',{class:'privacy-note',icon:'lock'},'送信者名やチャット本文は通知プレビューに表示しません。'),e('div',{class:'form-actions'},save));
}
function applicationServerKey(value='') {
  const base64=(value+'='.repeat((4-value.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/');
  return Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
}
async function enablePushSubscription(publicKey) {
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !publicKey) throw new Error('この端末では通知を利用できません。');
  const permission=await Notification.requestPermission();
  if (permission!=='granted') throw new Error('ブラウザの通知を許可してください。');
  const registration=await navigator.serviceWorker.ready;
  let subscription=await registration.pushManager.getSubscription();
  if (!subscription) subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:applicationServerKey(publicKey)});
  await api('/api/notifications/push','POST',subscription.toJSON());
}
async function removePushSubscription() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration=await navigator.serviceWorker.getRegistration();
    if (!registration) return;
    const subscription=await registration.pushManager.getSubscription();
    if (!subscription) return;
    await api('/api/notifications/push/remove','POST',{endpoint:subscription.endpoint}).catch(()=>{});
    await subscription.unsubscribe();
  } catch {}
}
function verificationCodeDialog(email) {
  const code=e('input',{id:'verify-code',inputmode:'numeric',autocomplete:'one-time-code',maxlength:12,placeholder:'確認コード'});
  const submit=e('button',{class:'button primary',type:'submit'},'認証する');
  const form=e('form',{class:'stack'},e('p',{class:'form-copy'},email+' に届いた確認コードを入力してください。'),e('label',{for:'verify-code'},'確認コード'),code,e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event=>{event.preventDefault();submit.disabled=true;try{await api('/api/contact/verify-confirm','POST',{code:code.value.trim()});toast('メールアドレスを認証しました。');await accountDialog();}finally{submit.disabled=false;}}));
  openDialog('メールアドレスを認証',form);
}

function richMessageText(value) {
  const body=e('p',{class:'message-text'});
  const pattern=/(https?:\/\/[^\s<]+)/g;
  for (const part of String(value||'').split(pattern)) {
    if (/^https?:\/\//.test(part)) body.append(e('a',{href:part,target:'_blank',rel:'noreferrer'},part));
    else body.append(document.createTextNode(part));
  }
  return body;
}
function attachmentCards(items=[]) {
  const host=e('div',{class:'message-attachments'});
  for (const item of items) {
    const image=item.type?.startsWith('image/');
    const video=item.type?.startsWith('video/');
    if (video) {
      host.append(e('figure',{class:'message-video'},e('video',{src:attachmentUrl(item.id),controls:true,preload:'none','aria-label':item.name || '添付動画'}),e('figcaption',{},item.name || '添付動画')));
      continue;
    }
    const link=e('a',{class:'message-attachment '+(image?'photo':'document'),href:attachmentUrl(item.id),target:'_blank',rel:'noreferrer'});
    if (image) link.append(e('img',{src:attachmentUrl(item.id),alt:item.name || '添付画像',loading:'lazy'}));
    else link.append(e('span',{class:'attachment-file-icon',icon:'file'}),e('span',{},e('b',{},item.name || '添付ファイル'),e('small',{},formatBytes(item.size))));
    host.append(link);
  }
  return host;
}
function openMessageMenu(m) {
  const room=currentRoom();
  const owned=m.uid===state.me.id;
  const options=[button('返信',()=>{closeDialog();mode('reply',m);},{icon:'reply'}),button('リアクション',()=>reactionDialog(m),{icon:'smile'})];
  if (owned) options.push(button('編集',()=>{closeDialog();mode('edit',m);},{icon:'edit'}));
  if (room?.owner===state.me.id || room?.kind==='dm') options.push(button(m.pinned?'アナウンスから外す':'アナウンスに表示',call(async()=>{await messageAction(m,'pin',{enabled:!m.pinned});closeDialog();}),{icon:'sparkles'}));
  if (owned || room?.owner===state.me.id) options.push(button('削除する',()=>confirmDialog('メッセージを削除しますか？','本文とリアクションが削除され、元に戻せません。','削除する',()=>messageAction(m,'delete',{})),{class:'button danger',icon:'x'}));
  openDialog('メッセージのメニュー',e('p',{class:'menu-excerpt'},excerpt(m.body,100)),e('div',{class:'message-menu'},...options));
}
function bindLongPress(node,m) {
  let timer;
  const clear=()=>{clearTimeout(timer);timer=null;};
  node.addEventListener('pointerdown',event=>{
    if (event.target.closest('button,a') || event.pointerType==='mouse') return;
    timer=setTimeout(()=>{timer=null;navigator.vibrate?.(25);openMessageMenu(m);},520);
  });
  for (const type of ['pointerup','pointercancel','pointermove']) node.addEventListener(type,clear,{passive:true});
  node.addEventListener('contextmenu',event=>{if(event.target.closest('a'))return;event.preventDefault();openMessageMenu(m);});
}
async function receiptDialog(m) {
  const data=await api('/api/messages/'+m.id+'/receipts');
  const copy=data.kind==='room' ? (data.count===null?'プライバシー保護のため、既読を共有した人が3人以上いるときだけ人数を表示します。':data.count+'人が既読です。') : (data.count===null?'共有された既読情報はありません。':data.count?'相手が既読です。':'共有された既読情報はありません。');
  openDialog('既読の確認',e('p',{class:'form-copy'},copy),...(data.people?.length?[e('ul',{class:'members'},...data.people.map(person=>e('li',{},avatar(person,'small'),e('span',{},person.name))))]:[]));
}
function messagePanel(m) {
  const owned=m.uid===state.me.id;
  const tools=e('div',{class:'message-actions'},iconButton('返信','reply',()=>mode('reply',m)),iconButton('リアクションを追加','smile',()=>reactionDialog(m)),iconButton('その他の操作','more',()=>openMessageMenu(m)));
  const body=m.deleted?e('p',{class:'message-deleted'},'削除されたメッセージ'):richMessageText(m.body);
  const reply = m.reply && !m.deleted ? button('',call(async () => {
    if (!m.reply_body) return;
    await selectRoom(m.room,m.reply);
  }),{class:'quoted','aria-label':m.reply_body?m.reply_name+'さんの返信元へ移動':'返信元は表示できません',disabled:!m.reply_body}) : null;
  if (reply) reply.append(e('span',{icon:'reply'}),e('strong',{},m.reply_body ? m.reply_name : '返信元'),e('span',{},m.reply_body || '削除されました'));
  const reactions = (m.reactions || []).map(r => button(r.emoji+' '+r.count,call(() =>
    messageAction(m,'reaction',{enabled:!r.mine,emoji:r.emoji})),{class:'reaction'+(r.mine?' active':''),'aria-pressed':!!r.mine+''}));
  if (!m.deleted) reactions.push(iconButton('リアクションを追加','smile',() => reactionDialog(m),{class:'icon reaction-add'}));
  const mentions=m.mentions?.length?e('div',{class:'message-mentions','aria-label':'メンション'},...m.mentions.map(person=>e('span',{},'@'+person.name))):null;
  const receipts=owned && state.me.shareReads && !m.deleted ? button('既読を確認',call(()=>receiptDialog(m)),{class:'receipt-button',icon:'checkCircle'}):null;
  const article=e('article',{class:'message'+(owned?' own':'')+(m.deleted?' deleted':''),id:'m-'+m.id,tabindex:'-1'},
    avatar(m),e('div',{class:'message-content'},
      e('header',{},e('b',{},m.name),owned?e('small',{class:'you'},'自分'):null,
        e('time',{datetime:new Date(m.at).toISOString()},formatTime(m.at)),
        m.edited && !m.deleted ? e('small',{},'編集済み'):null,m.pinned?e('span',{class:'message-pin',icon:'sparkles','aria-label':'アナウンス表示中'}):null),
      reply,mentions,body,!m.deleted && m.attachments?.length?attachmentCards(m.attachments):null,!m.deleted?e('div',{class:'message-meta'},e('div',{class:'reactions'},...reactions),receipts):null),m.deleted?null:tools);
  bindLongPress(article,m);
  return article;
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
  if (action==='pin') toast(body.enabled?'アナウンスに表示しました。':'アナウンスから外しました。');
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
  const uploads=state.uploads.get(room.id) || [];
  const preview=$('upload-preview');
  preview.hidden=!uploads.length;
  preview.replaceChildren(...uploads.map(item=>e('span',{class:'upload-chip'},e('span',{icon:item.type?.startsWith('image/')?'image':'file'}),e('span',{},item.name),iconButton(item.name+'を取り消す','x',()=>{
    state.uploads.set(room.id,uploads.filter(upload=>upload.id!==item.id)); renderComposer();
  }))));
  const attachmentAvailable=!!state.session?.attachmentsEnabled;
  $('attach').hidden=false;
  $('attach').disabled=!attachmentAvailable || state.sending.has(room.id);
  $('attach').title=attachmentAvailable?'画像やファイルを添付':'添付の接続準備中です';
  $('composer-note').textContent = !attachmentAvailable ? '添付の接続準備中です。メッセージは送信できます。' : (!status && field.value ? '下書きはこのタブに保存されます' : '');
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
  const attachments=(state.uploads.get(room)||[]).map(item=>item.id);
  const mentions=[...(state.mentions.get(room)||new Set())];
  if (!room || (!value && !attachments.length) || state.sending.has(room)) return;
  const status = state.modes.get(room);
  state.sending.add(room);
  renderComposer();
  try {
    if (status?.type==='edit') await api('/api/messages/'+status.message.id+'/edit','PATCH',{body:value});
    else {
      const payload = {body:value,reply:status?.message.id,attachments,mentions};
      const request = pendingSend(room,payload);
      try {
        await api('/api/rooms/'+room+'/messages','POST',{...payload,request});
      } catch (error) {
        if (error instanceof TypeError) throw new Error('送信の応答を確認できませんでした。同じメッセージを再送できます。');
        throw error;
      }
      sessionStorage.removeItem(pendingKey(room));
      rememberDraft(room,'');
      state.uploads.delete(room);
      state.mentions.delete(room);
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

function mentionPicker() {
  const room=currentRoom(); if (!room) return;
  const search=e('input',{type:'search',placeholder:'名前で絞り込み','aria-label':'メンバーを検索'});
  const list=e('div',{class:'mention-list'});
  const render=()=>{
    const query=search.value.trim().toLowerCase();
    const people=state.members.filter(person=>person.id!==state.me.id && (!query || person.name.toLowerCase().includes(query)));
    const nodes=people.map(person=>button('',()=>{
      const field=$('composer-text');
      const before=field.value.slice(0,field.selectionStart);
      const prefix=before && !/\s$/.test(before)?' ':'';
      field.setRangeText(prefix+'@'+person.name+' ',field.selectionStart,field.selectionEnd,'end');
      if (!state.mentions.has(room.id)) state.mentions.set(room.id,new Set());
      state.mentions.get(room.id).add(person.id); closeDialog(); remember(); field.focus();
    },{class:'mention-person'})).map((node,index)=>{const person=people[index];node.append(avatar(person,'small'),e('span',{},person.name));return node;});
    list.replaceChildren(...(nodes.length?nodes:[empty('該当するメンバーがいません')]));
  };
  search.addEventListener('input',render); render(); openDialog('メンバーをメンション',search,list);
}
async function handleAttachments(files) {
  const room=state.current; if (!room || !state.session?.attachmentsEnabled) return;
  const max=state.session.attachmentMaxBytes || 10*1024*1024;
  const existing=state.uploads.get(room)||[];
  $('composer-note').textContent='ファイルをアップロードしています…';
  for (const file of [...files].slice(0,3-existing.length)) {
    if (file.size>max) { toast(file.name+' は '+formatBytes(max)+' までです。'); continue; }
    const uploaded=await uploadFile(room,file);
    if (room!==state.current) return;
    existing.push(uploaded); state.uploads.set(room,existing); renderComposer();
  }
  $('composer-note').textContent=existing.length?'送信すると添付ファイルも共有されます':'';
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
  renderAnnouncement();
  if (state.detailTab==='about') renderDetails();
  else if (state.detailTab==='tasks' && state.tasks.get(id)?.items) void loadTasks(id);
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
  if (matchMedia('(max-width: 720px)').matches) setNavOpen(false);
  else $('desk').classList.remove('nav-open');
  $('latest').hidden = !target;
  if (id) localStorage.setItem('relay-open:'+state.me.id,id);
  renderNav();
  renderHeader();
  renderDetails();
  renderAnnouncement();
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
    renderAnnouncement();
    if (state.detailTab==='about') renderDetails();
    else if (state.detailTab==='tasks') void loadTasks(room.id);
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
  let socketOpen = false;
  let reconnectTimer;
  let retry = 1000;
  const poll = async () => {
    if (running || socketOpen || document.visibilityState !== 'visible') return;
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
  const openSocket = () => {
    clearTimeout(reconnectTimer);
    if (document.visibilityState!=='visible' || typeof WebSocket!=='function' ||
        state.stream?.readyState===WebSocket.CONNECTING || state.stream?.readyState===WebSocket.OPEN) return;
    try {
      const protocol=location.protocol==='https:'?'wss:':'ws:';
      const socket=new WebSocket(protocol+'//'+location.host+(webDemo?'/demo':'')+'/api/events');
      state.stream=socket;
      socket.addEventListener('open',()=>{socketOpen=true;retry=1000;setConnected(true);});
      socket.addEventListener('message',event=>{
        if (event.data==='ready' || event.data==='update') requestRefresh();
      });
      socket.addEventListener('close',()=>{
        socketOpen=false;
        setConnected(false);
        void poll();
        reconnectTimer=setTimeout(openSocket,retry);
        retry=Math.min(60_000,retry*2);
      });
    } catch { /* The revision poll remains available when WebSocket cannot be opened. */ }
  };
  document.addEventListener('visibilitychange',()=>{ void poll(); openSocket(); });
  openSocket();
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

function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone===true; }
function updateInstallOffer() { $('install-app').hidden=standalone() || (!state.installPrompt && !/iPhone|iPad|Macintosh/.test(navigator.userAgent)); }
async function installDialog() {
  if (state.installPrompt) {
    const prompt=state.installPrompt; state.installPrompt=null; closeDialog();
    await prompt.prompt(); await prompt.userChoice; updateInstallOffer(); return;
  }
  const safari=/iPhone|iPad/.test(navigator.userAgent);
  openDialog('ホーム画面に追加',e('div',{class:'install-guide'},e('span',{class:'install-hero',icon:'download'}),
    e('h3',{},safari?'Safari の共有メニューから追加できます':'ブラウザのメニューからインストールできます'),
    e('p',{},safari?'画面下の共有ボタンを押し、「ホーム画面に追加」を選んでください。':'アドレスバー付近のインストールアイコン、またはブラウザのメニューにある「アプリをインストール」を選んでください。'),
    e('p',{class:'privacy-note',icon:'lock'},'インストールしても、通知にはチャット本文を表示しません。')));
}
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();state.installPrompt=event;updateInstallOffer();});
window.addEventListener('appinstalled',()=>{state.installPrompt=null;updateInstallOffer();toast('ホーム画面に追加しました。');});

$('explore').onclick = () => discover();
$('official-contact').onclick = call(async () => {
  const {accounts} = await api('/api/official-accounts');
  const choices = accounts.map(account => button(account.name,call(async () => {
    const {room} = await api('/api/official-accounts/'+encodeURIComponent(account.id)+'/contact','POST',{});
    closeDialog();
    await updateInbox();
    await selectRoom(room);
  }),{class:'button wide'}));
  openDialog('運営に問い合わせる',e('p',{class:'pane-intro'},'問い合わせ内容は、選択した運営アカウントの担当者が確認します。'),
    ...(choices.length?choices:[empty('現在利用できる運営アカウントがありません。')]));
});
$('start-dm').onclick = () => discover(true);
$('create-room').onclick = createRoomDialog;
$('global-search').onclick = searchDialog;
$('account').onclick = call(accountDialog);
$('show-nav').onclick = () => {
  const mobile=matchMedia('(max-width: 720px)').matches;
  if (mobile) setNavOpen(!$('desk').classList.contains('nav-open'));
  else setNavOpen($('desk').classList.contains('nav-collapsed'));
};
$('install-app').onclick = installDialog;
$('latest').onclick = call(() => selectRoom(state.current));
$('mention').onclick = mentionPicker;
$('attach').onclick = () => $('attachment-input').click();
$('attachment-input').addEventListener('change',call(async event=>{await handleAttachments(event.target.files);event.target.value='';}));
$('emoji').onclick = () => {
  openDialog('絵文字を挿入',e('div',{class:'action-grid'},...emojiOptions.map(emoji => button(emoji,() => {
    closeDialog();
    const field = $('composer-text');
    field.setRangeText(emoji,field.selectionStart,field.selectionEnd,'end');
    remember();
    field.focus();
  },{class:'button reaction pick'}))));
};
$('help').onclick = () => openDialog('TowaNoteの使い方',
  e('div',{class:'help-list'},
    e('h3',{},'グループチャット'),e('p',{},'招待URLやQRコードから参加できます。作成者は、誰でも参加できる形式とパスワード制を選べます。'),
    e('h3',{},'ダイレクトメッセージ'),e('p',{},'当事者だけに表示される1対1の会話です。「＋」で相手を選びます。'),
    e('h3',{},'運営への問い合わせ'),e('p',{},'選んだ運営アカウントの担当者が対応します。一般ユーザー同士のダイレクトメッセージとは分けて表示されます。'),
    e('h3',{},'メッセージの操作'),e('p',{},'スマートフォンではメッセージを長押しすると、返信・リアクション・アナウンスなどのメニューが開きます。'),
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
  if (event.key==='Escape' && !$('dialog').open && !$('onboarding').open && matchMedia('(max-width: 960px)').matches) {
    if ($('desk').classList.contains('nav-open')) { setNavOpen(false); return; }
    if (!$('desk').classList.contains('details-collapsed')) { setDetailsOpen(false); return; }
  }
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
    state.session = session;
    state.me = session.me;
    if (!state.me) { loginView(session,oauthProblem()); return; }
    const profile=await api('/api/profile').catch(()=>state.me);
    Object.assign(state.me,profile);
    if (profile.needsProfile) await nicknameOnboarding();
    $('account').replaceChildren(avatar(state.me,'small',true));
    $('demo-badge').hidden = !session.demo;
    if (session.demo) $('desk').classList.add('demo');
    $('desk').hidden = false;
    const mobile=matchMedia('(max-width: 720px)').matches;
    const navOpen=localStorage.getItem('relay-nav-open')!=='0';
    if (!mobile) setNavOpen(navOpen);
    setDetailsOpen(!mobile && localStorage.getItem('relay-details-open')!=='0');
    updateInstallOffer();
    await updateInbox();
    await selectRoom(initialConversation());
    await pendingInvitation();
    if (session.poll) connectPolling(); else connect();
  } catch (error) {
    if (!state.me) loginView({providers:[]},error.message);
    else toast(error.message);
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
void start();
