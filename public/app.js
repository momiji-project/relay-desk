import { $, e, icon, button, iconButton, avatar, excerpt, formatDate, formatTime } from './ui.js';
import { businessCard, memberBusinessMenu } from './business-ui.js';
import { businessProfileCard } from './business-profile.js';
import { avatarImageSize, defaultAvatar, findAnimal, isCustomAvatar, otherAvatars, zodiacAvatars } from './avatars.js';
import { findReaction, findSticker, mascotReactions } from './stickers.js';
import { emojiPicker, insertEmoji } from './emoji-picker.js';
import { chatThemes, findChatTheme } from './chat-themes.js';
import { appearanceForm } from './appearance-ui.js';
import { closeGroupForm, roomVisibilityField } from './room-controls.js';
import { reactionArt, stickerArt, stickerPicker } from './sticker-ui.js';
import { attachmentAccept, canonicalAttachmentType, attachmentFormatMessage } from './attachment-formats.js';
import { attachmentMediaCard, generateAttachmentPreview, storeAttachmentPreview } from './attachment-preview.js';

const narrowChat = matchMedia('(max-width: 960px)');
const webDemo = /^\/demo\/?$/.test(location.pathname);
const entryPath = webDemo ? '/demo' : '/';
const inviteStorage = 'towanote-pending-invite';
const inviteParameter = new URL(location.href).searchParams.get('invite');
if (/^[A-Za-z0-9_-]{32}$/.test(inviteParameter || '')) sessionStorage.setItem(inviteStorage,inviteParameter);

const state = {
  me:null, inbox:[], current:null, rows:[], pins:[], members:[], older:false, jump:false,
  modes:new Map(), sending:new Set(), generation:0, stream:null, timer:null, session:null,
  uploads:new Map(), mentions:new Map(), privateQuotes:new Map(), detailTab:'about', mediaTab:'links',
  library:new Map(), note:new Map(), tasks:new Map(), articles:new Map(), installPrompt:null, detailsOpen:false, appearance:{}
};
const currentRoom = () => state.inbox.find(room => room.id === state.current);
const themeKey='towanote-appearance';
const tutorialKey=uid=>'towanote-guide-shown:'+uid;
function readThemePreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
let activeTheme=findChatTheme(readThemePreference(themeKey)) || chatThemes[0];
let appearanceWrite=Promise.resolve();
function applyTheme(theme) {
  activeTheme=theme;
  document.body.dataset.theme=theme.id;
  document.querySelector('meta[name="theme-color"]').content=theme.chrome;
}
function applyChatAppearance() {
  const room=currentRoom();
  const personal=room?.personalAppearance;
  const shared=room?.sharedAppearance;
  const color=personal?.color ?? shared?.color ?? state.appearance.color;
  const wallpaper=personal?.wallpaper ?? shared?.wallpaper ?? state.appearance.wallpaper ?? 'plain';
  const surface=$('conversation');
  if (color) surface.dataset.chatColor=color;
  else delete surface.dataset.chatColor;
  surface.dataset.wallpaper=wallpaper;
}
function saveAppearance(changes) {
  const uid=state.me?.id;
  const task=appearanceWrite.then(async()=>{
    if (!uid || state.me?.id!==uid) return;
    const saved=await api('/api/appearance','PATCH',changes);
    if (state.me?.id!==uid) return;
    state.appearance=saved;
    const theme=findChatTheme(saved.theme);
    if (theme) {
      applyTheme(theme);
      try { localStorage.setItem(themeKey+':'+uid,theme.id); } catch { /* The account copy is authoritative. */ }
    }
    applyChatAppearance();
    return saved;
  });
  appearanceWrite=task.catch(()=>{});
  return task;
}
applyTheme(activeTheme);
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
  const type=canonicalAttachmentType(file.name,file.type);
  if(!type) throw new Error(attachmentFormatMessage);
  const previewPromise=generateAttachmentPreview(file,type);
  const res = await fetch(apiPath('/api/rooms/'+room+'/uploads'),{
    method:'POST',headers:{'Content-Type':type,'X-File-Name':encodeURIComponent(file.name)},body:file
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'ファイルをアップロードできませんでした。');
  const preview=await previewPromise;
  if(preview && await storeAttachmentPreview(attachmentUrl(data.id),preview))data.preview=true;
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
  return room.kind === 'room' ? e('span',{class:normal?'room-symbol':'row-symbol',icon:'group3'}) : avatar(room,normal?'small':'tiny');
}
function officialAvatar(room) {
  const profile=room?.businessProfile;
  if (!profile) return null;
  return e('button',{type:'button',class:'official-profile-trigger','aria-label':profile.name+'の公式プロフィール',
    'aria-haspopup':'dialog',click:()=>showOfficialProfile(profile.id)},avatar(profile,'small'));
}
async function showOfficialProfile(account) {
  const content=e('div',{},e('p',{role:'status'},'読み込み中…'));
  openDialog('公式プロフィール',content);
  try {
    const {profile}=await api('/api/official-accounts/'+encodeURIComponent(account)+'/profile');
    if (content.isConnected && $('dialog').open) content.replaceChildren(businessProfileCard(profile));
  } catch (error) {
    if (content.isConnected && $('dialog').open) content.replaceChildren(e('p',{role:'alert'},error.message));
  }
}
function draftKey(room) { return 'relay-draft:'+state.me.id+':'+room; }
function rememberDraft(room,value) {
  const key = draftKey(room);
  if (value) sessionStorage.setItem(key,value);
  else sessionStorage.removeItem(key);
}
function readDraft(room) { return sessionStorage.getItem(draftKey(room)) || ''; }
function pendingKey(room,stickerId) { return 'relay-send:'+state.me.id+':'+room+(stickerId?':sticker':''); }
function pendingSend(room,payload) {
  const key = pendingKey(room,payload.stickerId);
  const cached = sessionStorage.getItem(key);
  if (cached) {
    const previous = JSON.parse(cached);
    const comparable=({body,stickerId,reply,quote,attachments=[],mentions=[]})=>JSON.stringify({body,stickerId,reply,quote,attachments,mentions});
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
function syncDrawerScrim() {
  const visible=narrowChat.matches && ($('desk').classList.contains('nav-open') || (state.detailsOpen && !!currentRoom()));
  $('drawer-scrim').classList.toggle('active',visible);
  $('drawer-scrim').setAttribute('aria-hidden',String(!visible));
}
function setNavOpen(open) {
  if (open && narrowChat.matches && state.detailsOpen) setDetailsOpen(false);
  $('desk').classList.toggle('nav-open',open && narrowChat.matches);
  $('desk').classList.toggle('nav-collapsed',!open && !narrowChat.matches);
  $('show-nav').setAttribute('aria-expanded',String(open));
  $('sidebar').inert=!open;
  $('sidebar').setAttribute('aria-hidden',String(!open));
  syncDrawerScrim();
  if (!narrowChat.matches) localStorage.setItem('relay-nav-open',open?'1':'0');
}
function syncDetailsVisibility() {
  const shown = state.detailsOpen && Boolean(currentRoom());
  $('desk').classList.toggle('details-collapsed',!shown);
  $('details').hidden = false;
  $('details').inert = !shown;
  $('details').setAttribute('aria-hidden',String(!shown));
  syncDrawerScrim();
  const trigger = document.querySelector('.detail-trigger');
  if (trigger) trigger.setAttribute('aria-expanded',String(shown));
}
function setDetailsOpen(open) {
  if (open && narrowChat.matches) setNavOpen(false);
  state.detailsOpen = open;
  syncDetailsVisibility();
  if (open) {
    renderDetails();
    revalidateSharedLinks();
    refreshVisibleArticles();
  }
}
function closeDetails() {
  setDetailsOpen(false);
  document.querySelector('.detail-trigger')?.focus();
}

const loginPhrase = value => e('span',{class:'login-phrase','data-qc-phrase':''},value);

function emailPasswordLogin(workspaceCode, supplementary = false) {
  const email = e('input',{id:'login-email',name:'email',type:'email',autocomplete:'username',maxlength:254,required:true});
  const password = e('input',{id:'login-password',name:'password',type:'password',autocomplete:'current-password',maxlength:1024,required:true});
  const errorMessage = e('p',{class:'form-error email-login-error',role:'alert',hidden:true});
  const submit = e('button',{type:'submit',class:'button primary'},'ログイン');
  const fieldsId = supplementary ? 'email-password-login' : 'email-login';
  const open = location.hash === '#'+fieldsId;
  const fields = e('form',{id:fieldsId,class:'email-login-fields',method:'post',hidden:!open,'aria-label':'パスワードでログイン'},
    e('label',{for:email.id},'メールアドレス'),email,
    e('label',{for:password.id},'パスワード'),password,errorMessage,submit);
  const link = e('a',{href:'#'+fieldsId,class:'email-login-link','aria-controls':fields.id,'aria-expanded':String(open)},
    supplementary ? 'パスワードでログイン' : 'メールでログインはこちら');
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

function emailCodeLogin(workspaceCode, passwordAvailable) {
  const email = e('input',{id:'login-code-email',type:'email',autocomplete:'email',maxlength:254,required:true});
  const otp = e('input',{id:'login-email-code',type:'text',inputmode:'numeric',autocomplete:'one-time-code',
    pattern:'[0-9]{6}',maxlength:6,required:true});
  const send = e('button',{type:'submit',class:'button primary'},'確認コードを送る');
  const verify = e('button',{type:'submit',class:'button primary'},'ログイン');
  const resend = e('button',{type:'button',class:'button'},'コードを再送する');
  const change = e('button',{type:'button',class:'button'},'メールアドレスを変更');
  const status = e('p',{class:'form-copy',role:'status',hidden:true});
  const message = e('p',{class:'form-error email-login-error',role:'alert',hidden:true});
  const requestForm = e('form',{class:'email-login-fields',method:'post','aria-label':'ログイン用確認コードを送信'},
    e('label',{for:email.id},'メールアドレス'),email,send);
  const verifyForm = e('form',{class:'email-login-fields',method:'post',hidden:true,'aria-label':'確認コードでログイン'},
    e('label',{for:otp.id},'確認コード（6桁）'),otp,verify,
    e('div',{class:'form-actions'},resend,change));
  const open = location.hash === '#email-login' || (passwordAvailable && location.hash === '#email-password-login');
  const fields = e('div',{id:'email-login',class:'email-login-fields',hidden:!open},
    e('p',{class:'form-copy'},'メールアドレスはログインの確認に使います。'),
    status,requestForm,verifyForm,message,passwordAvailable ? emailPasswordLogin(workspaceCode,true) : null);
  const link = e('a',{href:'#email-login',class:'email-login-link','aria-controls':fields.id,
    'aria-expanded':String(open)},'メールでログインはこちら');
  let challenge;

  link.addEventListener('click',event => {
    event.preventDefault();
    fields.hidden = false;
    link.setAttribute('aria-expanded','true');
    history.replaceState(null,'',link.hash);
    (challenge ? otp : email).focus();
  });

  function lock(busy) {
    for (const control of [send,verify,resend,change,email,otp]) control.disabled = busy;
  }
  async function requestCode() {
    lock(true);
    message.hidden = true;
    try {
      const result = await api('/api/auth/email/start','POST',{email:email.value,code:workspaceCode?.value});
      challenge = result.challenge;
      status.textContent = email.value.trim()+' に確認コードを送りました。';
      status.hidden = false;
      requestForm.hidden = true;
      verifyForm.hidden = false;
      otp.value = '';
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
    } finally {
      lock(false);
      (challenge ? otp : email).focus();
    }
  }
  requestForm.addEventListener('submit',event => {event.preventDefault();void requestCode();});
  resend.addEventListener('click',() => {void requestCode();});
  change.addEventListener('click',() => {
    challenge = undefined;
    status.hidden = message.hidden = verifyForm.hidden = true;
    requestForm.hidden = false;
    email.focus();
  });
  verifyForm.addEventListener('submit',async event => {
    event.preventDefault();
    lock(true);
    message.hidden = true;
    try {
      await api('/api/auth/email/confirm','POST',{challenge,code:otp.value,workspaceCode:workspaceCode?.value});
      location.replace(entryPath);
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
      lock(false);
      otp.select();
    }
  });
  return e('div',{class:'email-login'},link,fields);
}

function recoveryLinks(recovery) {
  const destinations=[
    [recovery?.officialLineUrl,'緊急連絡用LINEを開く'],
    [recovery?.statusUrl,'障害情報を見る']
  ];
  const links=[];
  for (const [url,label] of destinations) {
    if (typeof url!=='string' || !url.startsWith('https://')) continue;
    links.push(e('a',{href:url,target:'_blank',rel:'noopener noreferrer'},label));
  }
  if (!links.length) return null;
  return e('nav',{class:'recovery-links','aria-label':'サービスが使えないとき'},
    e('p',{},'障害時に備えて、案内先を登録・保存できます。'),e('div',{},...links));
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

  if (session.emailAvailable === true) form.append(session.emailCodeAvailable ?
    emailCodeLogin(code,session.emailPasswordAvailable) : emailPasswordLogin(code));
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
  const install = button(appleDesktopInstallMenu()?'Dockに追加':'ホーム画面に追加',installDialog,{id:'login-install',class:'email-login-link'});
  install.hidden = !guestInstallAvailable();
  $('login').replaceChildren(
    e('main',{class:'login-main'},e('div',{class:'login-card'},
      e('h1',{},session.demo?'TowaNoteを体験':'TowaNoteにログイン'),
      !session.demo&&e('p',{class:'login-description'},loginPhrase('初回ログイン後に'),loginPhrase('プロフィールを設定できます。')),
      form,!session.demo&&security,recoveryLinks(session.recovery),
      e('p',{class:'legal-links'},e('a',{href:'/terms'},'利用ルール'),
        e('a',{href:'/privacy'},'プライバシーポリシー'),install))),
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

async function prepareAvatarImage(file) {
  const original = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = avatarImageSize;
    const side = Math.min(original.width,original.height);
    const context = canvas.getContext('2d');
    context.drawImage(original,(original.width-side)/2,(original.height-side)/2,side,side,0,0,avatarImageSize,avatarImageSize);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  } finally {
    original.close();
  }
}

function avatarPicker(profile, onChange) {
  const current = e('span',{class:'avatar-current'});
  const feedback = e('p',{class:'avatar-feedback',role:'status',hidden:true});
  const updateChoice = () => {
    current.textContent = profile.avatarImage || isCustomAvatar(profile.avatar) ?
      'アップロード画像' : findAnimal(profile.avatar)?.label || '';
  };
  const field = e('fieldset',{class:'avatar-field'},e('legend',{},'アバター'));
  updateChoice();
  const trigger = button('アバターを選ぶ',() => {
    const dialog = $('avatar-dialog');
    const body = $('avatar-dialog-body');
    const selected = profile.avatarImage ? undefined : findAnimal(profile.avatar)?.id;
    const group = (title, animals) => e('section',{class:'avatar-group'},e('h3',{},title),
      e('div',{class:'avatar-picker'},...animals.map(({id,label}) => {
        const pick = button(label,() => {
          profile.avatar = id;
          delete profile.avatarImage;
          feedback.hidden = true;
          updateChoice();
          onChange?.(profile);
          dialog.close();
        },{class:'avatar-choice','aria-pressed':String(id===selected)});
        pick.prepend(avatar({name:label,avatar:id},'large',true));
        return pick;
      })));
    body.replaceChildren(group('十二支',zodiacAvatars),group('ほかの動物',otherAvatars));
    dialog.addEventListener('close',() => { body.replaceChildren(); trigger.focus(); },{once:true});
    dialog.showModal();
  },{class:'button avatar-trigger',icon:'image','aria-haspopup':'dialog','aria-controls':'avatar-dialog'});
  const fileInput = e('input',{type:'file',accept:'image/png,image/jpeg,image/webp',hidden:true});
  const upload = button('画像をアップロード',() => fileInput.click(),{class:'button avatar-trigger',icon:'upload'});
  fileInput.addEventListener('change',async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    feedback.hidden = false;
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      feedback.textContent = 'JPEG、PNG、WebPの画像を10MB以内で選んでください。';
      return;
    }
    field.disabled = true;
    feedback.textContent = '画像を読み込んでいます…';
    try {
      profile.avatarImage = await prepareAvatarImage(file);
      updateChoice();
      onChange(profile);
      feedback.hidden = true;
    } catch {
      feedback.textContent = '画像を読み込めませんでした。別の画像を選んでください。';
    } finally {
      field.disabled = false;
    }
  });
  field.append(e('div',{class:'avatar-control'},trigger,upload,current,fileInput),
    e('p',{class:'avatar-feedback'},'JPEG、PNG、WebP（10MBまで）。画像の中央を正方形に切り抜きます。'),feedback);
  return field;
}

function guardNicknameComposition(field, form) {
  let composing = false;
  let confirming = false;
  let confirmationTimer;
  const delaySubmission = () => {
    confirming = true;
    clearTimeout(confirmationTimer);
    confirmationTimer = setTimeout(() => { confirming = false; }, 0);
  };
  field.addEventListener('compositionstart', () => { composing = true; });
  field.addEventListener('compositionend', () => {
    composing = false;
    delaySubmission();
  });
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (composing || event.isComposing || event.keyCode === 229)) {
      delaySubmission();
    }
  });
  form.addEventListener('submit', event => {
    // Let the IME finish its own key action without submitting the nickname.
    if (composing || confirming) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, {capture:true});
}

function nicknameOnboarding() {
  return new Promise(resolve => {
    const dialog = $('onboarding');
    const profile = {name:state.me.name === 'メンバー' ? '' : state.me.name,color:state.me.color || 0,avatar:state.me.avatar || defaultAvatar};
    const name = e('input',{id:'nickname',maxlength:40,required:true,autocomplete:'nickname',placeholder:'例：あき、れいな'});
    name.value = profile.name;
    const preview = e('div',{class:'onboarding-preview'},avatar(profile,'large'),e('div',{},e('b',{},profile.name || 'ニックネーム'),e('small',{},'ほかのメンバーにはこのように見えます')));
    const updatePreview = () => {
      profile.name = name.value.trim();
      preview.replaceChildren(avatar(profile,'large'),e('div',{},e('b',{},profile.name || 'ニックネーム'),e('small',{},'ほかのメンバーにはこのように見えます')));
    };
    name.addEventListener('input',updatePreview);
    const avatarField = avatarPicker(profile,updatePreview);
    const submit = e('button',{class:'button primary wide',type:'submit'},'この名前ではじめる');
    const form = e('form',{class:'onboarding-card'},
      e('div',{class:'onboarding-mark'},e('span',{class:'brand-mark','aria-hidden':'true'})),
      e('p',{class:'eyebrow'},'WELCOME'),e('h1',{id:'onboarding-title'},'ここで呼ばれる名前を決めましょう'),
      e('p',{class:'form-copy'},'サインイン情報とは別に、コミュニティで表示するニックネームとアバターを選べます。'),
      preview,e('label',{for:'nickname'},'ニックネーム'),name,e('span',{class:'field-hint'},'本名でなくても大丈夫です。あとから変更できます。'),
      avatarField,submit);
    guardNicknameComposition(name, form);
    form.addEventListener('submit',call(async event => {
      event.preventDefault();
      if (avatarField.disabled) return;
      const nickname = name.value.trim();
      if (!nickname) { name.focus(); return; }
      submit.disabled = avatarField.disabled = true;
      try {
        const result = await api('/api/profile','PATCH',{name:nickname,avatar:profile.avatar,avatarImage:profile.avatarImage});
        const {appearance,...savedProfile}=result;
        Object.assign(state.me,savedProfile);
        state.appearance=appearance || state.appearance;
        dialog.close();
        resolve();
      } finally { submit.disabled = avatarField.disabled = false; }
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
  $('conversation').dataset.conversationKind = room?.kind || 'empty';
  syncDetailsVisibility();
  if (!room) {
    $('conversation-head').replaceChildren(e('div',{class:'conversation-titles'},e('h1',{},'会話')));
    return;
  }
  const kind = room.kind==='room' ? 'グループ' : 'DM';
  const trigger = document.querySelector('.detail-trigger') || iconButton('会話の詳細','info',() => {
    setDetailsOpen(!state.detailsOpen);
    if (state.detailsOpen) $('details').querySelector('.detail-close')?.focus();
  },{class:'icon outlined detail-trigger','aria-controls':'details','aria-expanded':String(state.detailsOpen)});
  const header=$('conversation-head');
  const wasFocused=document.activeElement;
  const profileFocused=wasFocused===header.querySelector('.official-profile-trigger');
  const profileTrigger=officialAvatar(room);
  header.replaceChildren(room.kind==='dm' ? profileTrigger || headingSymbol(room,true) : headingSymbol(room,true),
    e('div',{class:'conversation-titles conversation-title-line'},e('h1',{},room.title),
      e('span',{class:'conversation-kind',icon:room.kind==='dm'?'lock':null},kind)),
    e('div',{class:'header-actions'},room.kind==='room'?profileTrigger:null,trigger));
  if (wasFocused===trigger) trigger.focus();
  if (profileFocused) (profileTrigger || trigger).focus({preventScroll:true});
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
  const hasWorks=currentRoom()?.kind==='room';
  const available=hasWorks ? tabs : tabs.filter(([id])=>id!=='articles');
  const select = id => {
    state.detailTab = id;
    renderDetails();
    if (id==='shared') revalidateSharedLinks();
    if (id==='tasks' && state.tasks.get(state.current)?.items) void loadTasks(state.current);
    if (id==='articles') refreshVisibleArticles();
  };
  const host=e('div',{class:hasWorks?'detail-tabs':'detail-tabs detail-tabs-direct',role:'tablist','aria-label':'会話の情報'},...available.map(([id,label,svg]) =>
    button(label,() => select(id),{icon:svg,class:'detail-tab'+(state.detailTab===id?' active':''),role:'tab','data-tab':id,tabindex:state.detailTab===id?'0':'-1','aria-selected':String(state.detailTab===id)})));
  bindTabKeys(host,available.map(item=>item[0]),select);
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
  const manageable=room.kind==='room' && room.owner===state.me.id && !room.closed;
  const invite = manageable ?
    button('招待URLと参加設定',call(() => roomAccessDialog(room)),{class:'button wide',icon:'link'}) : null;
  const leave = room.kind==='room' && room.owner!==state.me.id && !room.closed ? button('このルームから退出',() => {
    confirmDialog('ルームから退出しますか？','再参加するまで、会話履歴や新しいメッセージは表示されません。','退出する',async () => {
      await api('/api/rooms/'+room.id+'/leave','POST'); await updateInbox(); await selectRoom(initialConversation());
    });
  },{class:'text-button subtle-action'}) : null;
  const tools = e('div',{class:'member-room-tools'},
    button(room.favorite?'お気に入りを解除':'お気に入りに追加',call(() => preferences({favorite:!room.favorite})),
      {icon:'star','aria-pressed':String(!!room.favorite)}),
    button(room.muted?'通知ミュートを解除':'通知をミュート',call(() => preferences({muted:!room.muted})),
      {icon:room.muted?'mute':'bell','aria-pressed':String(!!room.muted)}));
  return e('div',{class:'details-pane',role:'tabpanel'},
    e('div',{class:'details-main'},e('span',{class:'room-kind',icon:room.kind==='room'?'group3':'lock'},type),e('h3',{},room.title),e('p',{},description)),invite,tools,
    button('この会話だけの見た目',()=>appearanceDialog('personal',room),{class:'button wide',icon:'palette'}),
    room.kind==='room' && room.owner===state.me.id && !room.closed ?
      button('グループの標準の見た目',()=>appearanceDialog('shared',room),{class:'button wide',icon:'palette'}):null,
    pinPanel,memberPanel,leave,manageable?button('グループを解散',()=>{
      const form=closeGroupForm(room.title,async confirmation=>{
        await api('/api/rooms/'+encodeURIComponent(room.id)+'/close','POST',{confirmation});
        if (form.isConnected) closeDialog();
        await updateInbox();
        toast('グループを解散しました。');
      });
      openDialog('グループを解散',form);
    },{class:'text-button subtle-action'}):null);
}
function libraryKey(room,kind) { return room+':'+kind; }
function revalidateSharedLinks() {
  if (state.current && state.detailsOpen && state.detailTab==='shared' && state.mediaTab==='links' &&
      state.library.has(libraryKey(state.current,'links'))) void loadLibrary(state.current,'links');
}
function articleThumbnail(item,room) {
  const frame=e('span',{class:'article-thumbnail','aria-hidden':'true'},e('span',{icon:'link'}));
  const imagePath=item.image ? '/api/business/assets/'+encodeURIComponent(item.image) : item.preview ?
    '/api/rooms/'+encodeURIComponent(room)+'/link-thumbnail/'+item.mid+'?index='+item.index : '';
  if (imagePath) {
    const image=e('img',{src:apiPath(imagePath),alt:'',loading:'lazy'});
    image.addEventListener('error',()=>image.remove(),{once:true});
    frame.append(image);
  }
  return frame;
}
function libraryItem(item,kind) {
  if (kind==='links') {
    let host = '';
    try { host = new URL(item.url).hostname; } catch {}
    return e('a',{class:'library-item link-item',href:item.url,target:'_blank',rel:'noopener noreferrer'},
      articleThumbnail(item,state.current),
      e('span',{class:'library-copy'},e('b',{},excerpt(item.title || item.url,68)),
        e('small',{},host+' · '+formatDate(item.at))),e('span',{icon:'external'}));
  }
  const image = kind==='images' || item.type?.startsWith('image/');
  const video = kind==='videos' || item.type?.startsWith('video/');
  if(image || video)return attachmentMediaCard(item,attachmentUrl(item.id),{variant:'library',meta:formatBytes(item.size)+' · '+formatDate(item.at)});
  return e('a',{class:'library-item '+(image?'image-item':'file-item'),href:attachmentUrl(item.id),target:'_blank',rel:'noreferrer'},
    image ? e('img',{src:attachmentUrl(item.id),alt:'',loading:'lazy'}) : e('span',{class:'library-icon',icon:video?'video':'file'}),
    e('span',{class:'library-copy'},e('b',{},item.name || 'ファイル'),e('small',{},formatBytes(item.size)+' · '+formatDate(item.at))),e('span',{icon:'download'}));
}
function formatBytes(size=0) { return size<1024 ? size+' B' : size<1048576 ? Math.round(size/1024)+' KB' : (size/1048576).toFixed(1)+' MB'; }
function librarySearch(room,kind,record) {
  const scope=libraryKey(room,kind);
  const field=e('input',{type:'search',maxlength:80,placeholder:'ファイル名で検索','aria-label':'ファイル名で検索',
    value:record?.draft ?? record?.query ?? '','data-library-control':'query'});
  const submit=e('button',{type:'submit',class:'button','data-library-control':'submit'},'検索');
  const clear=record?.query ? iconButton('検索を解除','x',()=>{
    field.value='';
    field.focus();
    void loadLibrary(room,kind,undefined,'');
  },{class:'icon outlined'}) : null;
  const form=e('form',{class:'library-search',role:'search','aria-label':'共有された添付を検索','data-library-scope':scope},field,submit,clear);
  field.addEventListener('input',()=>{
    const current=state.library.get(scope);
    if (current) current.draft=field.value;
  });
  field.addEventListener('compositionstart',()=>{ field.dataset.libraryComposing=''; });
  field.addEventListener('compositionend',()=>{
    delete field.dataset.libraryComposing;
    if (field.hasAttribute('data-library-deferred')) {
      delete field.dataset.libraryDeferred;
      requestAnimationFrame(()=>{ if (field.isConnected) renderDetails(); });
    }
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (field.hasAttribute('data-library-composing')) return;
    void loadLibrary(room,kind,undefined,field.value.trim());
  });
  return form;
}
function detailsShared(room) {
  const kinds = [['links','リンク','link'],['images','画像','image'],['videos','動画','video'],['files','ファイル','file']];
  const record = state.library.get(libraryKey(room.id,state.mediaTab));
  const attachmentKind=state.mediaTab!=='links';
  let nodes;
  if (attachmentKind && !state.session?.attachmentsEnabled) nodes=[e('div',{class:'empty-panel'},e('span',{icon:'paperclip'}),e('b',{},'添付の接続準備中'),e('p',{},'メッセージとリンクは通常どおり利用できます。'))];
  else if (record?.error) nodes=[e('div',{class:'empty-panel'},e('b',{},'共有履歴を読み込めませんでした'),button('もう一度試す',call(()=>loadLibrary(room.id,state.mediaTab,record.failedBefore)),{class:'button'}))];
  else if (!record || (record.loading && !record.items.length)) nodes=[empty('共有履歴を読み込んでいます…')];
  else if (record.query && !record.items.length) nodes=[empty('該当するファイルはありません。')];
  else if (!record.items.length) nodes=[empty(state.mediaTab==='links'?'共有されたリンクはまだありません。':'共有された項目はまだありません。')];
  else nodes=record.items.map(item=>libraryItem(item,state.mediaTab));
  const list = e('div',{class:'library-list','aria-live':'polite'},...nodes);
  if (record?.next && !record.error) list.append(button('さらに読み込む',call(() => loadLibrary(room.id,state.mediaTab,record.next)),{class:'button library-more',disabled:record.loading}));
  queueMicrotask(() => { if (!record && (!attachmentKind || state.session?.attachmentsEnabled)) void loadLibrary(room.id,state.mediaTab); });
  const select=id=>{
    state.mediaTab=id;
    renderDetails();
    if (id==='links') revalidateSharedLinks();
  };
  const tabs=e('div',{class:'media-tabs',role:'tablist','aria-label':'共有履歴'},...kinds.map(([id,label,svg]) =>
    button(label,() => select(id),{icon:svg,class:'media-tab'+(state.mediaTab===id?' active':''),role:'tab','data-tab':id,tabindex:state.mediaTab===id?'0':'-1','aria-selected':String(state.mediaTab===id)})));
  bindTabKeys(tabs,kinds.map(item=>item[0]),select);
  const search=attachmentKind && state.session?.attachmentsEnabled ? librarySearch(room.id,state.mediaTab,record) : null;
  return e('div',{class:'details-pane',role:'tabpanel'},tabs,search,list);
}
async function loadLibrary(room,kind,before,requestedQuery) {
  const key = libraryKey(room,kind);
  const previous=state.library.get(key) || {items:[],query:''};
  const query=requestedQuery ?? previous.query;
  if (previous.loading && previous.query===query) return;
  const pending={...previous,query,loading:true,error:null};
  if (requestedQuery!==undefined) pending.draft=query;
  if (query!==previous.query) {
    pending.items=[];
    pending.next=null;
  }
  state.library.set(key,pending);
  const visible=()=>room===state.current && state.detailTab==='shared' && state.mediaTab===kind;
  if (visible()) renderDetails();
  try {
    const params=new URLSearchParams();
    if (kind!=='links') params.set('kind',kind);
    if (query) params.set('q',query);
    if (before) params.set('before',before);
    const resource=kind==='links'?'link-list':'library';
    const data=await api('/api/rooms/'+room+'/'+resource+'?'+params);
    if (state.library.get(key)!==pending) return;
    state.library.set(key,{...pending,items:before?[...pending.items,...data.items]:data.items,next:data.next,loading:false});
  } catch (error) {
    if (state.library.get(key)!==pending) return;
    state.library.set(key,{...pending,loading:false,error:error.message,failedBefore:before});
  }
  if (visible()) renderDetails();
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
  const list = e('div',{class:'task-list','aria-live':'polite'},...taskRows(room.id,record,room.closed));
  return e('div',{class:'details-pane',role:'tabpanel'},e('p',{class:'pane-intro'},'会話から生まれた「あとでやる」を、みんなで確認できます。'),room.closed?null:form,list);
}
function taskRows(room,record,closed) {
  return record?.items?.map(task => {
    const check=e('input',{type:'checkbox','aria-label':task.title,checked:!!task.done,disabled:!!closed});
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
    $('details').querySelector('.task-list')?.replaceChildren(...taskRows(room,record,currentRoom()?.closed));
  }
}
function articleRows(room,record) {
  if (!record?.items) return [record?.error ?
    e('div',{class:'empty-panel'},e('b',{},'作品案内を読み込めませんでした'),
      button('もう一度試す',()=>void loadArticles(room),{class:'button'})) :
    empty('作品案内を読み込んでいます…')];
  if (!record.items.length) return [empty('掲載中の作品はありません。')];
  return record.items.map(item=>{
    const link=e('a',{class:'article-card',href:item.url,target:'_blank',rel:'noopener noreferrer'},e('span',{class:'article-provider'},item.provider || '外部サイト'),e('b',{},item.title),e('small',{},item.preview?'体験用・決済なし':'販売サイトで見る'),e('span',{icon:'external'}));
    const row=e('div',{class:'article-row','data-article-id':item.id},link);
    if (record.canManage && !item.preview) row.append(button('案内から削除',call(async event=>{
      const control=event.currentTarget;
      control.disabled=true;
      try {
        await api('/api/rooms/'+room+'/articles/'+item.id,'PATCH',{remove:true});
        reviseArticles(room,items=>items.filter(article=>article.id!==item.id));
      } finally { control.disabled=false; }
    }),{class:'article-remove'}));
    return row;
  });
}
function memberArticleForm(room) {
  const title=e('input',{maxlength:100,required:true,placeholder:'作品タイトル','aria-label':'作品タイトル'});
  const url=e('input',{type:'url',required:true,placeholder:'https://…','aria-label':'作品URL'});
  const submit=e('button',{class:'button primary',type:'submit'},'追加');
  const form=e('form',{class:'article-form'},e('h3',{},'作品案内を追加'),title,url,submit);
  form.addEventListener('submit',call(async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    const enteredTitle=title.value;
    const enteredUrl=url.value;
    submit.disabled=true;
    try {
      const {article}=await api('/api/rooms/'+room+'/articles','POST',{title:enteredTitle.trim(),url:enteredUrl.trim()});
      if (title.value===enteredTitle && url.value===enteredUrl) form.reset();
      reviseArticles(room,items=>[article,...items.filter(item=>!item.preview && item.id!==article.id)]);
      toast('作品案内を追加しました。');
    } finally { submit.disabled=false; }
  }));
  return form;
}
function detailsArticles(room) {
  const record=state.articles.get(room.id);
  if (!record) queueMicrotask(()=>void loadArticles(room.id));
  const list=e('div',{class:'article-list','aria-live':'polite',tabindex:'-1'},...articleRows(room.id,record));
  const intro=state.session?.demo
    ? '作品ページへ進む流れを試せます。サンプルでは購入や購読登録は行われません。'
    : 'クリエイターが登録した作品の一覧です。購入や決済はリンク先のサービスで行います。';
  return e('div',{class:'details-pane',role:'tabpanel'},e('p',{class:'pane-intro'},intro),list,
    record?.canManage ? memberArticleForm(room.id) : null);
}
function refreshVisibleArticles() {
  if (state.detailsOpen && state.detailTab==='articles' && currentRoom()?.kind==='room') void loadArticles(state.current,true);
}
function reviseArticles(room,change) {
  const previous=state.articles.get(room);
  if (!previous?.items) return;
  updateArticleView(room,previous,{items:change(previous.items),canManage:previous.canManage});
  if (previous.refreshAgain && room===state.current) refreshVisibleArticles();
}
async function loadArticles(room,refresh=false) {
  const previous=state.articles.get(room);
  if (previous?.loading) {
    if (refresh) previous.refreshAgain=true;
    return;
  }
  const pending={...previous,loading:true,refreshAgain:false};
  state.articles.set(room,pending);
  let record;
  try { record=await api('/api/rooms/'+room+'/articles'); }
  catch { record={items:pending.items,canManage:pending.canManage,error:true}; }
  if (state.articles.get(room)!==pending) return;
  updateArticleView(room,previous,record);
  if (pending.refreshAgain && room===state.current) refreshVisibleArticles();
}
function updateArticleView(room,previous,record) {
  state.articles.set(room,record);
  if (room!==state.current || !state.detailsOpen || state.detailTab!=='articles') return;
  const list=$('details').querySelector('.article-list');
  if (!list || previous?.canManage!==record.canManage) { renderDetails(); return; }
  if (JSON.stringify(previous?.items)===JSON.stringify(record.items) && previous?.error===record.error) return;
  const active=document.activeElement;
  const selected=list.contains(active) && active.closest('[data-article-id]');
  list.replaceChildren(...articleRows(room,record));
  if (selected) {
    const selector=active.tagName==='BUTTON'?'button':'a';
    const replacement=[...list.querySelectorAll('[data-article-id]')].find(row=>row.dataset.articleId===selected.dataset.articleId);
    (replacement?.querySelector(selector) || list).focus({preventScroll:true});
  }
}
function renderDetails() {
  const room=currentRoom();
  if (!room || !state.detailsOpen) return;
  const details=$('details');
  const active=document.activeElement;
  const tab=details.contains(active) && active.getAttribute('role')==='tab' ? active.dataset.tab : '';
  const media=!!tab && active.classList.contains('media-tab');
  const searchScope=details.contains(active) && active.closest('[data-library-scope]');
  const searchControl=searchScope && active.dataset.libraryControl;
  if (searchControl==='query' && active.hasAttribute('data-library-composing') &&
      state.detailTab==='shared' && searchScope.dataset.libraryScope===libraryKey(room.id,state.mediaTab)) {
    active.dataset.libraryDeferred='';
    return;
  }
  const selection=searchControl==='query' ? [active.selectionStart,active.selectionEnd] : null;
  const body=state.detailTab==='shared'?detailsShared(room):state.detailTab==='articles'?detailsArticles(room):state.detailTab==='note'?detailsNote(room):state.detailTab==='tasks'?detailsTasks(room):detailsAbout(room);
  details.replaceChildren(e('div',{class:'details-title'},e('h2',{},room.kind==='dm'?'会話の詳細':'ルームの情報'),iconButton('サイドパネルを閉じる','x',closeDetails,{class:'icon detail-close'})),detailTabs(),body);
  if (tab) [...details.querySelectorAll(media?'.media-tab':'.detail-tab')]
    .find(item=>item.dataset.tab===tab)?.focus({preventScroll:true});
  const nextSearch=details.querySelector('[data-library-scope]');
  if (searchControl && nextSearch?.dataset.libraryScope===searchScope.dataset.libraryScope) {
    const replacement=nextSearch.querySelector('[data-library-control="'+searchControl+'"]');
    replacement?.focus({preventScroll:true});
    if (replacement && selection) replacement.setSelectionRange(...selection);
  }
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
      return e('div',{class:'result room-result'},e('span',{class:'workspace-icon',icon:'group3'}),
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
  const room=currentRoom();
  const local=e('input',{type:'checkbox',checked:!!room});
  const scope=room?e('label',{class:'search-scope'},local,'この会話だけを検索'):null;
  const output = e('div',{},empty('参加中のルームとダイレクトメッセージを検索します。'));
  let pending;
  let request = 0;
  const perform = async () => {
    const sequence = ++request;
    const query = search.value.trim();
    const params=new URLSearchParams({q:query});
    if (room && local.checked) params.set('room',room.id);
    const rows = query ? await api('/api/search?'+params) : [];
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
  local.addEventListener('change',call(perform));
  openDialog('メッセージを検索',search,scope,output);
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
  const visibility=roomVisibilityField();
  const submit = e('button',{class:'button primary',type:'submit'},'グループを作成');
  const form = e('form',{class:'stack'},e('label',{for:'room-name'},'ルーム名'),title,
    e('label',{for:'room-description'},'ルームの説明（任意）'),desc,
    e('label',{},'公開範囲'),visibility,
    e('label',{for:'room-access'},'参加方法'),access,
    e('label',{for:'room-password'},'参加パスワード'),password,
    e('p',{class:'form-note',icon:'info'},'作成後に招待URLとQRコードを発行できます。パスワードはURLに含まれません。'),
    e('div',{class:'form-actions'},submit));
  form.addEventListener('submit',call(async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const payload={title:title.value,description:desc.value,access:access.value,visibility:visibility.value};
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
  const loading=empty('招待設定を読み込んでいます…');
  openDialog('招待URLと参加設定',loading);
  let access=await api('/api/rooms/'+room.id+'/access');
  if (!loading.isConnected || !$('dialog').open) return;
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
  const visibility=roomVisibilityField(access.visibility==='public'?'public':'invite');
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
  const form=e('form',{class:'stack'},e('label',{},'公開範囲'),visibility,e('label',{},'参加方法'),mode,e('label',{},'参加パスワード'),password,
    e('p',{class:'form-note',icon:'lock'},'現在のパスワードを表示することはできません。新しいパスワードを入力すると更新されます。'),
    e('div',{class:'form-actions'},save));
  form.addEventListener('submit',call(async event=>{
    event.preventDefault(); save.disabled=true;
    try {
      const payload={access:mode.value,visibility:visibility.value};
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
  openDialog('グループへの招待',e('div',{class:'invite-preview'},e('span',{class:'workspace-icon',icon:'group3'}),
    e('h3',{},room.title),e('p',{},room.description || 'グループチャット'),e('small',{},room.members+'人が参加'),join));
}

function confirmDialog(title,body,action,work) {
  let confirm;
  confirm = button(action,call(async () => {
    confirm.disabled = true;
    try { await work(); if (confirm.isConnected) closeDialog(); }
    finally { confirm.disabled = false; }
  }),{class:'button danger'});
  openDialog(title,e('p',{class:'form-copy'},body),
    e('div',{class:'form-actions'},button('キャンセル',closeDialog),confirm));
}
async function accountDialog(focusNotificationEmail=false) {
  const loading=empty('設定を読み込んでいます…');
  openDialog('プロフィールと設定',loading);
  const [profile,contact,notifications] = await Promise.all([
    api('/api/profile').catch(() => ({...state.me})),
    api('/api/contact').catch(() => ({email:'',verified:false,outage:false,updates:false,deliveryAvailable:false})),
    api('/api/notifications').catch(() => ({mode:'off',push:{available:false},email:{available:false,verified:false}}))
  ]);
  if (!$('dialog').open || !loading.isConnected) return;
  const draft={...profile};
  const name=e('input',{id:'profile-name',maxlength:40,required:true,autocomplete:'nickname'}); name.value=profile.name || '';
  const preview=e('div',{class:'profile-preview'},avatar(draft,'large'),e('div',{},e('b',{},draft.name),e('small',{},'コミュニティで表示されるプロフィール')));
  const redraw=()=>preview.replaceChildren(avatar(draft,'large'),e('div',{},e('b',{},name.value.trim()||'ニックネーム'),e('small',{},'コミュニティで表示されるプロフィール')));
  name.addEventListener('input',redraw);
  const reads=e('input',{type:'checkbox'}); reads.checked=!!profile.shareReads;
  const groupReadNames=e('input',{type:'checkbox'});
  groupReadNames.checked=reads.checked && !!profile.shareGroupReadNames;
  groupReadNames.disabled=!reads.checked;
  reads.addEventListener('change',()=>{
    groupReadNames.disabled=!reads.checked;
    if (!reads.checked) groupReadNames.checked=false;
  });
  const avatarField = avatarPicker(draft,redraw);
  const profileSubmit=e('button',{class:'button primary',type:'submit'},'プロフィールを保存');
  const profileForm=e('form',{class:'settings-section stack'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'user'}),e('div',{},e('h3',{},'プロフィール'),e('p',{},'サインイン情報とは別に、ここで見せる姿を選べます。'))),
    preview,e('label',{for:'profile-name'},'ニックネーム'),name,avatarField,
    e('label',{class:'switch-row'},reads,e('span',{},e('b',{},'既読を共有する'),
      e('small',{},'一般の1対1では双方の同意が必要です。公式の会話では、同意した既読がBusinessの表示設定に従って共有されます。'))),
    e('label',{class:'switch-row'},groupReadNames,e('span',{},e('b',{},'グループの既読にニックネームを表示する'),
      e('small',{},'オンにしてから参加中に届いた投稿について、投稿者に既読とニックネームを共有します。'))),
    e('div',{class:'form-actions'},profileSubmit));
  guardNicknameComposition(name, profileForm);
  profileForm.addEventListener('submit',call(async event=>{
    event.preventDefault();
    if (avatarField.disabled) return;
    profileSubmit.disabled = avatarField.disabled = true;
    reads.disabled=groupReadNames.disabled=true;
    try {
      const changes={name:name.value.trim(),avatar:draft.avatar,avatarImage:draft.avatarImage};
      if (reads.checked!==!!draft.shareReads) changes.shareReads=reads.checked;
      if (groupReadNames.checked!==!!draft.shareGroupReadNames) changes.shareGroupReadNames=groupReadNames.checked;
      const {appearance:_appearance,...updated}=await api('/api/profile','PATCH',changes);
      Object.assign(draft,updated);
      delete draft.avatarImage;
      reads.checked=!!updated.shareReads;
      groupReadNames.checked=reads.checked && !!updated.shareGroupReadNames;
      redraw();
      Object.assign(state.me,updated); $('account').replaceChildren(avatar(state.me,'small',true)); await refresh(); toast('プロフィールを保存しました。');
    } finally {
      profileSubmit.disabled=avatarField.disabled=reads.disabled=false;
      groupReadNames.disabled=!reads.checked;
    }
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
    e('div',{class:'form-actions'},contactSave),recoveryLinks(contact.recovery));
  if (!contact.deliveryAvailable && !contact.verified) contactSection.append(e('p',{class:'form-note'},'メール配信は現在準備中です。アドレスを認証しておくと、利用可能になったときに選べます。'));
  const noticeSection=notificationSection(notifications);
  const installSection=e('section',{class:'settings-section install-settings'},e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'download'}),e('div',{},e('h3',{},'ホーム画面から開く'),e('p',{},'ブラウザ版をアプリのようにすぐ開けます。'))),button('ホーム画面への追加方法',installDialog,{class:'button'}));
  const signout=e('div',{class:'sign-out'},button('サインアウト',call(async()=>{
    await removePushSubscription();
    await api('/api/logout','POST');
    sessionStorage.removeItem(tutorialKey(state.me.id));
    const prefixes=['relay-draft:','relay-send:'].map(prefix=>prefix+state.me.id+':');
    for (const key of Object.keys(sessionStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))) sessionStorage.removeItem(key);
    location.replace(entryPath);
  }),{icon:'logout'}));
  $('dialog-body').replaceChildren(profileForm,contactSection,noticeSection,installSection,signout);
  if (focusNotificationEmail) email.focus();
  else name.focus();
}
function notificationSection(settings) {
  const group=e('div',{class:'notice-modes',role:'radiogroup','aria-label':'通知の受け取り方'});
  const deliveryStatus=e('p',{class:'form-note',role:'status',hidden:true});
  const selectedMode=()=>group.querySelector('input:checked')?.value || 'off';
  let working=false;
  const needsHomeScreen=appleMobileDevice() && !standalone();
  const availableModes=new Map([
    ['push',!!settings.push?.available && pushSupportedOnThisDevice()],
    ['email',!!settings.email?.available && !!settings.email?.verified],
    ['off',true]
  ]);
  const options=[
    ['push','端末で受け取る','ブラウザやホーム画面に新着だけを知らせます。',availableModes.get('push')],
    ['email','メールで受け取る','認証済みメールアドレスへ新着を知らせます。',availableModes.get('email')],
    ['off','通知しない','TowaNoteを開いたときだけ新着を確認します。',true]
  ];
  for (const [value,label,copy,available] of options) {
    const radio=e('input',{type:'radio',name:'notice-mode',value,disabled:!available}); radio.checked=settings.mode===value;
    const unavailable=value==='push' && needsHomeScreen ? 'ホーム画面に追加したあとに選べます。' :
      value==='email' ? 'メール認証後に選べます。' : 'この端末では利用できません。';
    group.append(e('label',{class:'notice-mode'+(!available?' disabled':'')},radio,
      e('span',{},e('b',{},label),e('small',{},available?copy:unavailable))));
  }
  const homeScreenGuide=needsHomeScreen ? e('div',{class:'stack'},
    e('p',{class:'form-note'},'iPhone・iPadの端末通知は、TowaNoteをホーム画面に追加し、ホーム画面のアイコンから開くと設定できます。'),
    button('ホーム画面に追加する手順',installDialog,{class:'button'})) : null;
  const save=button('通知設定を保存',call(async()=>{
    const mode=selectedMode();
    working=true;
    deliveryStatus.hidden=true;
    updateControls();
    try {
      if (mode==='push') await enablePushSubscription(settings.push.publicKey);
      settings=await api('/api/notifications','PATCH',{mode});
      if (mode!=='push') await removePushSubscription();
      toast('通知設定を保存しました。');
    } finally {
      working=false;
      updateControls();
    }
  }),{class:'button primary'});
  const test=button('テスト通知を送る',call(async()=>{
    const mode=settings.mode;
    working=true;
    deliveryStatus.hidden=true;
    updateControls();
    try {
      await api('/api/notifications/test','POST',{mode});
      deliveryStatus.textContent=mode==='email'
        ? 'テストメールを送信しました。確認済みアドレスの受信箱で確認してください。'
        : 'テスト通知を送信しました。この端末の通知で確認してください。';
      deliveryStatus.hidden=false;
    } finally {
      working=false;
      updateControls();
    }
  }),{class:'button'});
  function updateControls(){
    const available=availableModes.get(settings.mode) && (settings.mode==='push' ? settings.push?.subscribed :
      settings.mode==='email' && settings.email?.verified);
    save.disabled=working || !availableModes.get(selectedMode());
    test.hidden=!available;
    test.disabled=working || selectedMode()!==settings.mode || !availableModes.get(settings.mode);
  }
  group.addEventListener('change',()=>{
    deliveryStatus.hidden=true;
    updateControls();
  });
  updateControls();
  return e('section',{class:'settings-section stack'},
    e('div',{class:'settings-heading'},e('span',{class:'settings-icon',icon:'bell'}),
      e('div',{},e('h3',{},'新着メッセージの通知'),e('p',{},'1対1の新着と自分宛てのメンションを、端末またはメールで受け取れます。'))),
    group,homeScreenGuide,e('p',{class:'privacy-note',icon:'lock'},'送信者名やチャット本文は通知プレビューに表示しません。'),
    e('div',{class:'form-actions'},test,save),deliveryStatus);
}
function applicationServerKey(value='') {
  const base64=(value+'='.repeat((4-value.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/');
  return Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
}
async function enablePushSubscription(publicKey) {
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window) || !publicKey) throw new Error('この端末では通知を利用できません。');
  const permission=await Notification.requestPermission();
  if (permission!=='granted') throw new Error('ブラウザの通知を許可してください。');
  let timer, subscription;
  try {
    subscription=await Promise.race([
      (async()=>{
        const registration=await navigator.serviceWorker.ready;
        return await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
          userVisibleOnly:true,applicationServerKey:applicationServerKey(publicKey)
        });
      })(),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Push registration timed out')),12_000);})
    ]);
  } catch {
    throw new Error('端末通知を登録できませんでした。ブラウザの通知許可を確認して、もう一度お試しください。');
  } finally { clearTimeout(timer); }
  await api('/api/notifications/push','POST',subscription.toJSON());
}
async function restorePushSubscription() {
  if (webDemo || !('Notification' in window) || Notification.permission!=='granted' ||
      !('serviceWorker' in navigator)) return;
  const settings=await api('/api/notifications');
  if (settings.mode!=='push' || settings.push?.subscribed || !settings.push?.available) return;
  const registration=await navigator.serviceWorker.ready;
  const subscription=await registration.pushManager.getSubscription();
  if (subscription) await api('/api/notifications/push','POST',subscription.toJSON());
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
    if (video || image) {
      host.append(attachmentMediaCard(item,attachmentUrl(item.id),{variant:'message',meta:formatBytes(item.size)}));
      continue;
    }
    const link=e('a',{class:'message-attachment '+(image?'photo':'document'),href:attachmentUrl(item.id),target:'_blank',rel:'noreferrer'});
    link.append(e('span',{class:'attachment-file-icon',icon:'file'}),e('span',{},e('b',{},item.name || '添付ファイル'),e('small',{},formatBytes(item.size))));
    host.append(link);
  }
  return host;
}
function openMessageMenu(m) {
  const room=currentRoom();
  const owned=m.uid===state.me.id;
  if (room?.closed) return;
  const conversation=room?.businessMode!=='broadcast';
  const options=[button('リアクション',()=>reactionDialog(m),{icon:'smile'})];
  if (conversation) options.unshift(button('返信',()=>{closeDialog();mode('reply',m);},{icon:'reply'}));
  if (owned && conversation && !m.stickerId) options.push(button('編集',()=>{closeDialog();mode('edit',m);},{icon:'edit'}));
  if (room?.owner===state.me.id || room?.kind==='dm') options.push(button(m.pinned?'アナウンスから外す':'アナウンスに表示',call(async()=>{await messageAction(m,'pin',{enabled:!m.pinned});closeDialog();}),{icon:'sparkles'}));
  if (owned || room?.owner===state.me.id) options.push(button('削除する',()=>confirmDialog('メッセージを削除しますか？','本文とリアクションが削除され、元に戻せません。','削除する',()=>messageAction(m,'delete',{})),{class:'button danger',icon:'x'}));
  if (!owned && !m.deleted && room?.kind==='room') options.push(button('非公開で個別相談',call(()=>consultPrivately(m)),{icon:'lock'}));
  if (!owned && !m.deleted) options.push(button('通報する',()=>reportMessage(m),{icon:'flag'}));
  openDialog('メッセージのメニュー',e('p',{class:'menu-excerpt'},excerpt(m.body,100)),e('div',{class:'message-menu'},...options));
}
async function consultPrivately(message) {
  const origin=state.current;
  const reference=await api('/api/rooms/'+encodeURIComponent(origin)+'/consult','POST',{message:message.id});
  if (state.current!==origin) return;
  confirmDialog('非公開で個別相談',reference.quote.name+'の投稿「'+excerpt(reference.quote.body,110)+'」を添えて、個別チャットへ移動します。',
    '個別チャットへ',async()=>{
      const path=reference.account?'/api/official-accounts/'+encodeURIComponent(reference.account)+'/contact':'/api/dm';
      const {room}=await api(path,'POST',reference.peer?{peer:reference.peer}:{});
      if ($('dialog-title').textContent==='非公開で個別相談') closeDialog();
      state.privateQuotes.set(room,reference.quote);
      await updateInbox();
      await selectRoom(room);
      $('composer-text').focus();
    });
}
function reportMessage(message) {
  const categories = [['spam','迷惑行為'],['abuse','嫌がらせ'],['fraud','不審な案内'],['privacy','個人情報'],['other','その他']];
  const category=e('select',{id:'report-category'},...categories.map(([value,label])=>e('option',{value},label)));
  const reason=e('textarea',{id:'report-reason',rows:4,maxlength:240,placeholder:'気になった点を入力できます'});
  const send=e('button',{type:'submit',class:'button primary'},'通報を送信');
  const error=e('p',{class:'form-error',role:'alert',hidden:true});
  const form=e('form',{class:'stack'},
    e('p',{class:'form-copy'},'サイト運営者に、選んだメッセージの抜粋と通報理由が送られます。'),
    e('label',{for:'report-category'},'通報の種類'),category,
    e('label',{for:'report-reason'},'補足（任意）'),reason,error,
    e('div',{class:'form-actions'},send));
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (send.disabled) return;
    send.disabled=true;
    error.hidden=true;
    try {
      await api('/api/reports','POST',{room:message.room,message:message.id,category:category.value,reason:reason.value.trim()});
      if (form.isConnected) closeDialog();
      toast('通報を受け付けました。');
    } catch (failure) {
      error.textContent=failure.message;
      error.hidden=false;
    } finally { send.disabled=false; }
  });
  openDialog('メッセージを通報',form);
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
  const generation=state.generation;
  const data=await api('/api/messages/'+m.id+'/receipts');
  if (generation!==state.generation) return;
  const people=data.people || [];
  const group=data.kind==='room';
  const copy=group
    ? (data.count===null ? '既読を共有した人が3人以上のときに人数を表示します。' : data.count+'人が既読を共有しています。')
    : (data.count ? '相手が既読です。' : '共有された既読情報はありません。');
  const content=[e('p',{class:'form-copy'},copy)];
  if (people.length) {
    if (group) content.push(e('h3',{},'名前を共有した人'));
    content.push(e('ul',{class:'members'},...people.map(person=>e('li',{},avatar(person,'small'),e('span',{},person.name)))));
  }
  openDialog('既読の確認',...content);
}
function reactionCounter(message,reaction) {
  const mascot=findReaction(reaction.emoji);
  const pressed=Boolean(reaction.mine);
  const control=button(mascot?String(reaction.count):reaction.emoji+' '+reaction.count,call(()=>
    messageAction(message,'reaction',{enabled:!pressed,emoji:reaction.emoji})),
  {class:'reaction'+(mascot?' towa-sticker-reaction':'')+(pressed?' active':''),
    disabled:!!currentRoom()?.closed,'aria-pressed':String(pressed),'aria-label':(mascot?.label || reaction.emoji)+' '+reaction.count+'件'});
  if (mascot) control.prepend(reactionArt(mascot));
  return control;
}
function messagePanel(m) {
  const owned=m.uid===state.me.id;
  const tools=e('div',{class:'message-actions'},
    currentRoom()?.businessMode==='broadcast'?null:iconButton('返信','reply',()=>mode('reply',m)),
    iconButton('リアクションを追加','smile',()=>reactionDialog(m)),iconButton('その他の操作','more',()=>openMessageMenu(m)));
  const sticker=!m.deleted && findSticker(m.stickerId);
  const body=m.deleted?e('p',{class:'message-deleted'},'削除されたメッセージ'):sticker?stickerArt(sticker):richMessageText(m.body);
  const reply = m.reply && !m.deleted ? button('',call(async () => {
    if (!m.reply_body) return;
    await selectRoom(m.room,m.reply);
  }),{class:'quoted','aria-label':m.reply_body?m.reply_name+'さんの返信元へ移動':'返信元は表示できません',disabled:!m.reply_body}) : null;
  if (reply) reply.append(e('span',{icon:'reply'}),e('strong',{},m.reply_body ? m.reply_name : '返信元'),e('span',{},m.reply_body || '削除されました'));
  const reactions = (m.reactions || []).map(reaction=>reactionCounter(m,reaction));
  if (!m.deleted && !currentRoom()?.closed) reactions.push(iconButton('リアクションを追加','smile',() => reactionDialog(m),{class:'icon reaction-add'}));
  const mentions=m.mentions?.length?e('div',{class:'message-mentions','aria-label':'メンション'},...m.mentions.map(person=>e('span',{},'@'+person.name))):null;
  const receipts=owned && (currentRoom()?.kind==='room' || state.me.shareReads) && !m.deleted && currentRoom()?.memberReceipts!==false ?
    button('既読を確認',call(()=>receiptDialog(m)),{class:'receipt-button',icon:'checkCircle'}):null;
  const officialCard=!m.deleted && m.business ? businessCard(m.business.card,id=>apiPath('/api/business/assets/'+encodeURIComponent(id))) : null;
  const articleCard=!m.deleted && m.linkCard ? e('a',{class:'chat-article-card',href:m.linkCard.url,target:'_blank',rel:'noopener noreferrer'},
    articleThumbnail(m.linkCard,m.room),e('span',{},e('b',{},m.linkCard.title),e('small',{},excerpt(m.linkCard.url,90))),
    e('span',{icon:'external','aria-hidden':'true'})) : null;
  const article=e('article',{class:'message'+(owned?' own':'')+(m.deleted?' deleted':''),id:'m-'+m.id,tabindex:'-1'},
    (m.officialAuthor && !m.deleted ? officialAvatar(currentRoom()) : null) || avatar(m),e('div',{class:'message-content'},
      e('header',{},e('b',{class:'message-author'},m.name),owned?e('small',{class:'you'},'自分'):null,
        e('time',{datetime:new Date(m.at).toISOString()},formatTime(m.at)),
        m.edited && !m.deleted ? e('small',{},'編集済み'):null,m.pinned?e('span',{class:'message-pin',icon:'sparkles','aria-label':'アナウンス表示中'}):null),
      e('div',{class:'message-body-row'},
        e('div',{class:'message-bubble'+(sticker&&!reply&&!m.quote?' towa-sticker-bubble':'')},reply,mentions,m.quote && !m.deleted ? e('blockquote',{class:'private-quote'},
          e('b',{},m.quote.name || 'グループからの引用'),e('span',{},m.quote.body)) : null,
          !m.deleted && m.business ? e('span',{class:'business-message-label'},'公式配信') : null,
          body,officialCard,articleCard,!m.deleted && m.attachments?.length?attachmentCards(m.attachments):null),
        m.deleted || currentRoom()?.closed ? null : tools),
      !m.deleted?e('div',{class:'message-meta'},e('div',{class:'reactions'},...reactions),receipts):null));
  bindLongPress(article,m);
  return article;
}
function reactionDialog(m) {
  openDialog('リアクションを追加',e('div',{class:'towa-reaction-grid'},...mascotReactions.map(reaction => {
    const mine = Boolean(m.reactions?.some(r=>r.emoji===reaction.id && r.mine));
    const pick=e('button',{type:'button',class:'towa-reaction-choice','aria-label':reaction.label+(mine?'を解除':'を追加'),
      'aria-pressed':String(mine)},reactionArt(reaction),e('span',{},reaction.label));
    pick.addEventListener('click',call(async()=>{
      pick.disabled=true;
      try {
        await messageAction(m,'reaction',{enabled:!mine,emoji:reaction.id});
        if (pick.isConnected) closeDialog();
      } finally {
        pick.disabled=false;
      }
    }));
    return pick;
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
  const field = $('composer-text');
  if (reset) field.value = status?.type==='edit' ? status.value : readDraft(room.id);
  const broadcast = room.businessMode==='broadcast';
  $('composer').hidden=broadcast || room.closed;
  if (broadcast || room.closed) {
    $('composer-note').textContent=room.closed?'このグループは解散済みです。履歴は閲覧できます。':'この会話は配信専用です。';
    $('composer-note').classList.add('business-feed-note');
    return;
  }
  $('composer-note').classList.remove('business-feed-note');
  const quote=state.privateQuotes.get(room.id);
  $('compose-mode').hidden = !status && !quote;
  $('compose-mode').replaceChildren();
  if (status) $('compose-mode').append(e('span',{icon:status.type==='edit'?'edit':'reply'}),
    e('span',{},status.type==='edit'?'メッセージを編集中':status.message.name+' さんに返信 · '+excerpt(status.message.body || status.message.attachments?.[0]?.name || '添付ファイル',54)),
    iconButton('キャンセル','x',() => cancelMode(room.id)));
  else if (quote) $('compose-mode').append(e('span',{icon:'lock'}),
    e('span',{},'引用 · '+quote.name+' · '+excerpt(quote.body,72)),
    iconButton('引用を外す','x',()=>{state.privateQuotes.delete(room.id);renderComposer();}));
  field.placeholder = room.kind==='room' ? '# '+room.title+' にメッセージを送る' : room.title+' さんにメッセージを送る';
  $('room-scope').replaceChildren(e('span',{icon:room.kind==='room'?'group3':'lock'}),room.kind==='room'?'公開ルーム':'DM');
  $('send').firstElementChild.textContent = status?.type==='edit' ? '保存' : '送信';
  $('send').disabled = state.sending.has(room.id);
  $('open-stickers').disabled = status?.type==='edit' || state.sending.has(room.id);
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
  if (state.current!==m.room || currentRoom()?.businessMode==='broadcast') return;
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
async function postMemberMessage(room,payload) {
  const key=pendingKey(room,payload.stickerId);
  const request = pendingSend(room,payload);
  try {
    await api('/api/rooms/'+room+'/messages','POST',{...payload,request});
  } catch (error) {
    if (error instanceof TypeError) throw new Error('送信の応答を確認できませんでした。同じメッセージを再送できます。');
    throw error;
  }
  sessionStorage.removeItem(key);
}
function openStickers() {
  const room=currentRoom();
  if (!room || room.businessMode==='broadcast') return;
  openDialog('スタンプ',stickerPicker({defaultCharacter:findAnimal(state.me.avatar)?.id,preferences:{
    load:()=>api('/api/sticker-preferences'),
    favorite:(id,favorite)=>api('/api/sticker-preferences','PATCH',{id,favorite})
  },onSend:async(stickerId,picker)=>{
    const status=state.modes.get(room.id);
    if (state.current!==room.id || currentRoom()?.businessMode==='broadcast' || status?.type==='edit' || state.sending.has(room.id)) {
      throw new Error('会話を開き直してからスタンプを送信してください。');
    }
    const quote=state.privateQuotes.get(room.id);
    const payload={stickerId,reply:status?.message.id,...(quote?{quote:{room:quote.room,mid:quote.mid}}:{})};
    state.sending.add(room.id);
    renderComposer();
    try {
      await postMemberMessage(room.id,payload);
      state.modes.delete(room.id);
      state.privateQuotes.delete(room.id);
      if (picker.isConnected) closeDialog();
      if (state.current===room.id) await selectRoom(room.id).catch(error=>toast(error.message));
    } finally {
      state.sending.delete(room.id);
      renderComposer();
    }
  }}));
}
async function sendMessage(event) {
  event.preventDefault();
  const room = state.current;
  const value = $('composer-text').value.trim();
  const attachments=(state.uploads.get(room)||[]).map(item=>item.id);
  const mentions=[...(state.mentions.get(room)||new Set())];
  if (!room || currentRoom()?.businessMode==='broadcast' || (!value && !attachments.length) || state.sending.has(room)) return;
  const status = state.modes.get(room);
  state.sending.add(room);
  renderComposer();
  try {
    if (status?.type==='edit') await api('/api/messages/'+status.message.id+'/edit','PATCH',{body:value});
    else {
      const quote=state.privateQuotes.get(room);
      const payload = {body:value,reply:status?.message.id,attachments,mentions,
        ...(quote?{quote:{room:quote.room,mid:quote.mid}}:{})};
      await postMemberMessage(room,payload);
      rememberDraft(room,'');
      state.uploads.delete(room);
      state.mentions.delete(room);
      state.privateQuotes.delete(room);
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
  const previousMode=currentRoom()?.businessMode;
  const previousClosed=currentRoom()?.closed;
  const previousReceipts=currentRoom()?.memberReceipts;
  const previousProfile=currentRoom()?.businessProfile;
  state.inbox = await api('/api/inbox');
  applyChatAppearance();
  renderNav();
  const nextProfile=currentRoom()?.businessProfile;
  if (previousProfile?.id!==nextProfile?.id || previousProfile?.revision!==nextProfile?.revision) renderHeader();
  if (currentRoom()?.businessMode!==previousMode || currentRoom()?.closed!==previousClosed) {
    menuFetchedAt=0;
    renderComposer();
    renderTimeline();
  } else if (currentRoom()?.memberReceipts!==previousReceipts) renderTimeline();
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
let menuRoom;
let menuValue;
let menuFetchedAt=0;
let menuLoading=false;
let menuRevision=0;
function resetBusinessMenu() {
  menuRoom=currentRoom()?.id;
  menuRevision++;
  menuValue=null;
  menuFetchedAt=0;
  menuLoading=false;
  $('business-menu-host').hidden=true;
  $('business-menu-host').replaceChildren();
}
function renderBusinessMenu(room,data,path,generation) {
  if (room.id!==menuRoom) return;
  const active=currentRoom();
  if (active && active.businessMode!==data.mode) {
    active.businessMode=data.mode;
    renderComposer();
    renderTimeline();
  }
  const value=JSON.stringify([data,!!room.closed]);
  if (value===menuValue) return;
  const host=$('business-menu-host');
  const isOpen=host.querySelector('details')?.open;
  const insertText=data.mode==='broadcast' || room.closed ? null : text=>{
    if (currentRoom()?.closed) return;
    if (state.modes.get(room.id)?.type==='edit') {
      toast('メッセージの編集を終えてからお使いください。');
      return;
    }
    const field=$('composer-text');
    const value=field.value ? field.value+'\n'+text : text;
    if (value.length>field.maxLength) {
      toast('入力できる文字数を超えています。');
      return;
    }
    field.value=value;
    remember();
    field.focus();
  };
  const view=memberBusinessMenu(data,id=>apiPath('/api/business/assets/'+encodeURIComponent(id)),call(async subscribed=>{
    await requestBusinessMenu(room,path,generation,{subscribed});
    if (generation===state.generation) toast(subscribed?'個別配信を再開しました。':'個別配信を停止しました。');
  }),isOpen,insertText);
  menuValue=value;
  host.replaceChildren(...(view?[view]:[]));
  host.hidden=!view;
}
async function requestBusinessMenu(room,path,generation,change) {
  const revision=++menuRevision;
  menuLoading=true;
  try {
    const data=await api(path,change?'PATCH':'GET',change);
    if (generation===state.generation && revision===menuRevision) renderBusinessMenu(room,data,path,generation);
  } catch (error) {
    if (change) throw error;
  } finally {
    if (generation===state.generation && revision===menuRevision) {
      menuFetchedAt=Date.now();
      menuLoading=false;
    }
  }
}
async function refreshBusinessMenu() {
  const room=currentRoom();
  if (!room || !(room.business || room.official) || menuLoading || Date.now()-menuFetchedAt<20_000) return;
  await requestBusinessMenu(room,'/api/rooms/'+encodeURIComponent(room.id)+'/business-menu',state.generation);
}
async function selectRoom(id, target) {
  if (state.current !== id) remember();
  const generation = ++state.generation;
  state.current = id || null;
  applyChatAppearance();
  if (state.detailTab==='articles' && currentRoom()?.kind!=='room') state.detailTab='about';
  state.jump = !!target;
  state.rows = [];
  state.members = [];
  state.pins = [];
  state.older = false;
  if (narrowChat.matches) setNavOpen(false);
  $('latest').hidden = !target;
  if (id) localStorage.setItem('relay-open:'+state.me.id,id);
  renderNav();
  renderHeader();
  renderDetails();
  refreshVisibleArticles();
  renderAnnouncement();
  renderComposer(true);
  resetBusinessMenu();
  void refreshBusinessMenu();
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
    void refreshBusinessMenu();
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
      const version=row=>row.deleted?'deleted':row.edited ?? null;
      const previousUpdates=new Map(state.rows.map(row=>[row.id,version(row)]));
      const linksMayHaveChanged=changes.rows.some(row=>!previousUpdates.has(row.id) ||
        previousUpdates.get(row.id)!==version(row));
      const edge = changes.rows[0]?.id || 0;
      const previous = state.rows.filter(m=>m.id<edge && (!visibleAtEnd || state.rows.length>50));
      state.rows = [...previous,...changes.rows];
      state.older = previous.length ? state.older : changes.more;
      renderTimeline();
      if (linksMayHaveChanged && (!state.detailsOpen || state.detailTab!=='shared' || state.mediaTab!=='links')) {
        state.library.delete(libraryKey(room.id,'links'));
      } else if (linksMayHaveChanged) revalidateSharedLinks();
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
    else if (state.detailTab==='articles') refreshVisibleArticles();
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
    if (document.visibilityState !== 'visible') return;
    void refreshBusinessMenu();
    if (running || socketOpen) return;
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
function appleMobileDevice() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
}
function appleDesktopInstallMenu() {
  const agent=navigator.userAgent;
  const safariVersion=agent.match(/Version\/(\d+)(?:\.\d+)* Safari\//)?.[1];
  return agent.includes('Macintosh') && !appleMobileDevice() && Number(safariVersion)>=17;
}
function pushSupportedOnThisDevice() {
  return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window &&
    (!appleMobileDevice() || standalone());
}
function installAvailable() {
  return !standalone() && Boolean(state.installPrompt || appleMobileDevice() || appleDesktopInstallMenu());
}
function guestInstallAvailable() {
  return installAvailable() && !sessionStorage.getItem(inviteStorage);
}
function updateInstallOffer() {
  const available=installAvailable();
  $('install-app').hidden=!available;
  $('install-app').lastElementChild.textContent=appleDesktopInstallMenu()?'Dockに追加':'ホームに追加';
  if ($('login-install')) $('login-install').hidden=!guestInstallAvailable();
}
async function installDialog() {
  if (state.installPrompt) {
    const prompt=state.installPrompt; state.installPrompt=null; closeDialog();
    await prompt.prompt(); await prompt.userChoice; updateInstallOffer(); return;
  }
  const appleMobile=appleMobileDevice();
  const appleDesktop=appleDesktopInstallMenu();
  const title=appleDesktop?'Dockに追加':'ホーム画面に追加';
  const heading=appleDesktop?'Safariの共有メニューから追加できます':
    appleMobile?'共有メニューから追加できます':'ブラウザのメニューからインストールできます';
  const instructions=appleDesktop?'macOS Sonoma以降のSafariで、共有メニューまたは「ファイル」メニューから「Dockに追加」を選んでください。':
    appleMobile?'共有ボタンを押し、「ホーム画面に追加」を選びます。「ウェブアプリとして開く」が表示されたらオンにして追加し、ホーム画面のTowaNoteを開いてください。':
    'アドレスバー付近のインストールアイコン、またはブラウザのメニューにある「アプリをインストール」を選んでください。';
  openDialog(title,e('div',{class:'install-guide'},e('span',{class:'install-hero',icon:'download'}),
    e('h3',{},heading),e('p',{},instructions),
    e('p',{class:'privacy-note',icon:'lock'},'インストールしても、通知にはチャット本文を表示しません。')));
}
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();state.installPrompt=event;updateInstallOffer();});
window.addEventListener('appinstalled',()=>{state.installPrompt=null;updateInstallOffer();toast('ホーム画面に追加しました。');});

$('explore').onclick = () => discover();
async function showContact() {
  const loading = empty('運営アカウントを読み込んでいます…');
  openDialog('お問い合わせ',settingsBack(),loading);
  let accounts;
  try { ({accounts} = await api('/api/official-accounts')); }
  catch (error) { if (loading.isConnected) loading.textContent = error.message; return; }
  if (!$('dialog').open || !loading.isConnected) return;
  const choices = accounts.map(account => button(account.name,call(async () => {
    const {room} = await api('/api/official-accounts/'+encodeURIComponent(account.id)+'/contact','POST',{});
    closeDialog();
    await updateInbox();
    await selectRoom(room);
  }),{class:'button wide'}));
  openDialog('お問い合わせ',settingsBack(),e('p',{class:'pane-intro'},'問い合わせ内容は、選択した運営アカウントの担当者が確認します。'),
    ...(choices.length?choices:[empty('現在利用できる運営アカウントがありません。')]));
}
function settingsBack() {
  return button('‹ 設定に戻る',workspaceSettings,{class:'button settings-back'});
}
function themeDialog() {
  const list=e('div',{class:'settings-menu'});
  const status=e('p',{class:'form-copy',role:'status'});
  for (const theme of chatThemes) {
    const option=button('',async()=>{
      if (theme===activeTheme || option.disabled) return;
      const previous=activeTheme;
      for (const item of list.children) item.disabled=true;
      applyTheme(theme);
      for (const item of list.children) item.setAttribute('aria-pressed',String(item===option));
      try {
        await saveAppearance({theme:theme.id});
        status.textContent='テーマを保存しました。';
      } catch (error) {
        applyTheme(previous);
        for (const item of list.children) item.setAttribute('aria-pressed',String(item.dataset.themeOption===previous.id));
        status.textContent=error.message;
      } finally {
        for (const item of list.children) item.disabled=false;
        if (option.isConnected) option.focus({preventScroll:true});
      }
    },{class:'settings-item','data-theme-option':theme.id,'aria-pressed':String(theme===activeTheme)});
    option.append(e('span',{class:'theme-swatch','data-theme':theme.id,'aria-hidden':'true'}),
      e('span',{class:'settings-item-copy'},e('b',{},theme.name),e('small',{},theme.description)),
      e('span',{class:'theme-check',icon:'check'}));
    list.append(option);
  }
  openDialog('テーマを変更',settingsBack(),status,list);
  list.querySelector('[aria-pressed="true"]').focus();
}
function appearanceDialog(scope,room) {
  const global=scope==='global';
  const shared=scope==='shared';
  const values=global ? state.appearance : shared ? room.sharedAppearance : room.personalAppearance;
  const title=global?'全体の壁紙とメッセージ色':shared?'グループの標準の見た目':'この会話だけの見た目';
  const form=appearanceForm({scope,values,onSave:async changes=>{
    if (global) { await saveAppearance(changes); return; }
    const path='/api/rooms/'+encodeURIComponent(room.id)+'/appearance'+(shared?'/shared':'');
    const updated=await api(path,'PATCH',changes);
    const saved=state.inbox.find(item=>item.id===room.id);
    if (saved) {
      saved.personalAppearance=updated.personal;
      saved.sharedAppearance=updated.shared;
      applyChatAppearance();
    }
  }});
  openDialog(title,...(global?[settingsBack()]:[]),form);
}
async function devicesDialog() {
  const list=e('div',{class:'device-list',role:'region','aria-label':'ログイン中の端末一覧'},empty('読み込んでいます…'));
  openDialog('ログイン中の端末',list,settingsBack());
  try {
    const {devices}=await api('/api/devices');
    if (!list.isConnected) return;
    list.replaceChildren(...devices.map(device=>{
      const action=device.current ? e('span',{class:'device-current'},'現在の端末') :
        button('ログアウト',()=>confirmDialog('この端末をログアウトしますか？',device.label+'のログインを終了します。',
          'この端末をログアウト',async()=>{
            await api('/api/devices/'+encodeURIComponent(device.id)+'/revoke','POST',{});
            toast('選択した端末をログアウトしました。');
            await devicesDialog();
          }),{class:'button'});
      const seen=device.lastSeen ?? device.last_seen;
      const time=seen ? new Intl.DateTimeFormat('ja-JP',{dateStyle:'short',timeStyle:'short'}).format(seen) : '';
      return e('div',{class:'device-row'},e('span',{},e('b',{},device.label),e('small',{},'最終アクセス '+time)),action);
    }));
    if (!devices.length) list.append(empty('ログイン中の端末情報がありません。'));
  } catch (error) {
    if(list.isConnected) list.replaceChildren(e('p',{class:'form-error',role:'alert'},error.message));
  }
}
function supportContactDialog() {
  const categories=[['general','使い方'],['account','アカウント・ログイン'],['billing','料金・請求'],['bug','不具合'],
    ['safety','安全性・通報に関する相談'],['other','その他']];
  const category=e('select',{id:'support-category'},...categories.map(([id,name])=>e('option',{value:id},name)));
  const body=e('textarea',{id:'support-body',rows:6,required:true,maxlength:2000,spellcheck:true});
  const feedback=e('p',{class:'form-error',role:'alert',hidden:true});
  const submit=e('button',{type:'submit',class:'button primary'},'運営に送信');
  const form=e('form',{class:'stack'},e('p',{class:'form-copy'},'アカウントの名前や登録メールアドレスは添えずに、入力した内容を運営へ届けます。'),
    e('label',{for:category.id},'お問い合わせの種類'),category,e('label',{for:body.id},'お問い合わせ内容'),body,
    feedback,e('div',{class:'form-actions'},submit));
  let pending;
  form.onsubmit=async event=>{
    event.preventDefault();
    if (submit.disabled) return;
    const text=body.value.trim();
    if (!text) { body.focus(); return; }
    if (pending?.category!==category.value || pending?.body!==text) {
      pending={category:category.value,body:text,idempotencyKey:crypto.randomUUID()};
    }
    submit.disabled=category.disabled=body.disabled=true;
    feedback.hidden=true;
    try {
      const result=await api('/api/support/contact','POST',pending);
      if (!form.isConnected) return;
      openDialog('お問い合わせ',e('p',{role:'status'},result.simulated?
        '体験版でお問い合わせの操作を確認しました。':'お問い合わせを受け付けました。'),settingsBack());
    } catch (error) {
      if (form.isConnected) { feedback.textContent=error.message; feedback.hidden=false; }
    } finally { submit.disabled=category.disabled=body.disabled=false; }
  };
  openDialog('運営へのお問い合わせ',settingsBack(),form);
  category.focus();
}
function workspaceSettings() {
  const setting = (id,title,description,svg,onClick) => e('button',{type:'button',id,class:'settings-item',click:onClick},
    e('span',{class:'settings-icon',icon:svg}),
    e('span',{class:'settings-item-copy'},e('b',{},title),e('small',{},description)),
    e('span',{class:'settings-item-arrow',icon:'arrow'}));
  openDialog('設定',e('div',{class:'settings-menu'},
    setting('profile-settings','プロフィールと通知','ニックネームや通知方法を変更する','user',call(()=>accountDialog())),
    setting('device-settings','ログイン中の端末','ログインの確認と端末ごとのログアウト','lock',call(devicesDialog)),
    setting('theme-settings','テーマを変更',activeTheme.name,'palette',themeDialog),
    setting('wallpaper-settings','全体の壁紙とメッセージ色','会話の既定の見た目を変更する','palette',()=>appearanceDialog('global')),
    setting('official-contact','Businessへのお問い合わせ','公式窓口でチャットする','chat',call(showContact)),
    setting('support-contact','運営へのお問い合わせ','フォームでTowaNoteの運営に送る','help',supportContactDialog),
    setting('help','使い方','チャットの基本操作を見る','help',showHelp)));
}
$('workspace-settings').onclick = workspaceSettings;
$('start-dm').onclick = () => discover(true);
$('create-room').onclick = createRoomDialog;
$('global-search').onclick = searchDialog;
$('account').onclick = call(()=>accountDialog());
$('show-nav').onclick = () => setNavOpen($('show-nav').getAttribute('aria-expanded')!=='true');
$('drawer-scrim').onclick = () => {
  if ($('desk').classList.contains('nav-open')) { setNavOpen(false); $('show-nav').focus(); }
  else if (state.detailsOpen) closeDetails();
};
narrowChat.addEventListener('change',() => {
  if ($('desk').hidden) return;
  setNavOpen(!narrowChat.matches && localStorage.getItem('relay-nav-open')!=='0');
  if (narrowChat.matches) setDetailsOpen(false);
});
$('install-app').onclick = installDialog;
$('latest').onclick = call(() => selectRoom(state.current));
$('mention').onclick = mentionPicker;
$('attachment-input').accept = attachmentAccept;
$('attach').onclick = () => $('attachment-input').click();
$('attachment-input').addEventListener('change',call(async event=>{await handleAttachments(event.target.files);event.target.value='';}));
$('open-stickers').append(reactionArt(findReaction('towa-wave')));
$('open-stickers').onclick = openStickers;
$('emoji').onclick = () => {
  const room=state.current;
  const field=$('composer-text');
  const start=field.selectionStart;
  const end=field.selectionEnd;
  openDialog('絵文字を挿入',emojiPicker({onSelect:emoji=>{
    if (state.current!==room || field.readOnly) { closeDialog(); return; }
    if (!insertEmoji(field,emoji,start,end)) { toast('メッセージは4000文字以内で入力してください。'); return; }
    closeDialog();
    field.focus();
  }}));
};
function quickStartGuide() {
  const suppress=e('input',{type:'checkbox'});
  suppress.checked=state.appearance.tutorial==='hidden';
  const feedback=e('p',{class:'form-copy',role:'status'});
  suppress.addEventListener('change',async()=>{
    const checked=suppress.checked;
    suppress.disabled=true;
    feedback.textContent='';
    try { await saveAppearance({tutorial:checked?'hidden':'intro'}); }
    catch(error){suppress.checked=!checked;feedback.textContent=error.message;}
    finally{suppress.disabled=false;}
  });
  const introduction=e('div',{class:'towa-intro-heading'},
    avatar({name:'レッサーパンダ',avatar:'red-panda'},'large',true),
    e('div',{},e('b',{},'TowaNoteへようこそ！'),e('p',{},'レッサーパンダが使い方をご案内します。')));
  const highlights=e('div',{class:'towa-intro-options'},
    e('p',{},e('b',{},'チャット通知はメールでも受け取れます。'),
      '「プロフィールと通知」で指定のアドレスを認証してから、「メールで受け取る」を選べます。'),
    e('p',{},'グループには招待URLから参加できます。DMは当事者だけに表示されます。'),
    e('p',{},'投稿を長押しすると、引用付きの返信やリアクションを使えます。'));
  openDialog('はじめてのTowaNote',introduction,highlights,
    e('label',{class:'switch-row'},suppress,e('span',{},'次回から表示しない')),feedback,
    e('div',{class:'form-actions'},button('通知の設定を開く',call(()=>accountDialog(true)),{class:'button'}),
      button('チャットを始める',closeDialog,{class:'button primary'})));
}
function showHelp() {
  openDialog('TowaNoteの使い方',settingsBack(),
  button('初回チュートリアルを見る',quickStartGuide,{class:'button wide',icon:'help'}),
  e('div',{class:'help-list'},
    e('h3',{},'グループチャット'),e('p',{},'招待URLやQRコードから参加できます。作成者は、誰でも参加できる形式とパスワード制を選べます。'),
    e('h3',{},'ダイレクトメッセージ'),e('p',{},'当事者だけに表示される1対1の会話です。「＋」で相手を選びます。'),
    e('h3',{},'運営への問い合わせ'),e('p',{},'選んだ運営アカウントの担当者が対応します。一般ユーザー同士のダイレクトメッセージとは分けて表示されます。'),
    e('h3',{},'新着通知'),e('p',{},'設定の「プロフィールと通知」で、端末か認証済みメールアドレスを選べます。会話ごとに通知をミュートできます。'),
    e('h3',{},'メッセージの操作'),e('p',{},'スマートフォンではメッセージを長押しすると、返信・リアクション・アナウンスなどのメニューが開きます。'),
    e('h3',{},'キーボード'),e('p',{},'Cmd / Ctrl + K で検索。Enter で送信、Shift + Enter で改行します。')));
}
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
  if ($('avatar-dialog').open) return;
  if (event.key==='Escape' && !$('dialog').open && !$('onboarding').open) {
    if ($('desk').classList.contains('nav-open')) { setNavOpen(false); $('show-nav').focus(); return; }
    if (state.detailsOpen) { closeDetails(); return; }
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
    state.appearance=session.appearance || {};
    applyTheme(findChatTheme(state.appearance.theme) || findChatTheme(readThemePreference(themeKey+':'+state.me.id)) ||
      findChatTheme(readThemePreference(themeKey)) || chatThemes[0]);
    const profile=await api('/api/profile').catch(()=>state.me);
    Object.assign(state.me,profile);
    if (profile.needsProfile) await nicknameOnboarding();
    $('account').replaceChildren(avatar(state.me,'small',true));
    $('demo-badge').hidden = !session.demo;
    if (session.demo) $('desk').classList.add('demo');
    $('desk').hidden = false;
    setNavOpen(!narrowChat.matches && localStorage.getItem('relay-nav-open')!=='0');
    setDetailsOpen(false);
    updateInstallOffer();
    await updateInbox();
    await selectRoom(initialConversation());
    await pendingInvitation();
    if (state.appearance.tutorial==='intro' && !sessionStorage.getItem(tutorialKey(state.me.id))) {
      const offer=()=>{
        if (state.appearance.tutorial==='intro' && !$('dialog').open) {
          sessionStorage.setItem(tutorialKey(state.me.id),'1');
          quickStartGuide();
        }
      };
      if ($('dialog').open) $('dialog').addEventListener('close',offer,{once:true});
      else offer();
    }
    if (session.poll) connectPolling(); else connect();
    void restorePushSubscription().catch(()=>{});
  } catch (error) {
    if (!state.me) loginView({providers:[]},error.message);
    else toast(error.message);
  }
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
void start();
