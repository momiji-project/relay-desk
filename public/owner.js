import { $, e } from './ui.js';

const demoPath = location.pathname.startsWith('/demo/');
const prefix = demoPath ? '/demo' : '';
const views = {
  overview:['概要','サイト全体の利用状況と直近の操作を確認できます。'],
  users:['利用者','ニックネームと利用状態を確認し、必要に応じて一時停止できます。'],
  groups:['グループ','公開・招待制のグループと、参加を受け付けているかを確認できます。'],
  businesses:['Businessアカウント','各アカウントの利用状況と公式配信の設定を確認できます。'],
  recovery:['継続連絡','サービスを利用できない場合に案内する公開連絡先を設定します。'],
  reports:['通報','利用者が報告したメッセージを確認し、対応状況を記録できます。'],
  audit:['操作履歴','サイト管理画面で行った操作の日時と理由を確認できます。']
};
const labels = {users:'利用者',groups:'グループ',businesses:'Businessアカウント',messages:'メッセージ',reports:'未対応の通報',notifications:'通知'};
const auditKinds = {user:'利用者',group:'グループ',business:'Businessアカウント',report:'通報',owner:'サイト運営者'};
const operations = {paused:'停止',resumed:'再開',resolved:'対応済み',reopened:'再開',login:'ログイン',logout:'ログアウト',
  'recovery-updated':'継続連絡を更新'};
const providers = {google:'Google',line:'LINE',sms:'電話','email-code':'メール（確認コード）',
  'firebase-email':'メール','pilot-email':'テスト用メール',demo:'テスト利用者'};
const categories = {spam:'迷惑行為',abuse:'嫌がらせ',fraud:'不審な案内',privacy:'個人情報',other:'その他'};
const time = new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short'});
const counter = new Intl.NumberFormat('ja-JP');
const rowsPerPage = 50;
const menu = [...document.querySelectorAll('[data-view]')];
let view = 'overview';
let requestSequence = 0;
let query = '';
let offset = 0;
let inviteOffset = 0;
let pendingAction;
let mutationBusy = false;
let inviteBusy = false;
let inviteSequence = 0;
let recoverySequence = 0;
let ownerSession = null;

async function api(path, method='GET', body) {
  const response = await fetch(prefix+path,{method,cache:'no-store',credentials:'same-origin',
    headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)});
  const result = await response.json().catch(()=>({}));
  if (!response.ok) {
    const error=new Error(result.error || '情報を取得できませんでした。');
    error.status=response.status;
    error.data=result;
    throw error;
  }
  return result;
}

function message(host,text,error=false) {
  host.textContent=text || '';
  host.classList.toggle('owner-error',error);
  host.hidden=!text;
}
const secondary = (label,click,extra={}) => e('button',{type:'button',class:'owner-secondary',click,...extra},label);
const timestamp = value => {
  if(!value)return NaN;
  const numeric=Number(value);
  return Number.isFinite(numeric)?numeric:new Date(value).getTime();
};
const formatted = value => Number.isFinite(timestamp(value)) ? time.format(timestamp(value)) : '—';
const badge = (label,flagged=false) => e('span',{class:'owner-tag'+(flagged?' flagged':'')},label);
const entity = item => item.name || item.title || item.id;
const entityLabel = item => e('div',{},e('b',{},entity(item)),
  entity(item)===item.id ? null : e('p',{class:'owner-excerpt'},'ID '+item.id));

function table(headings,rows,emptyText) {
  if (!rows.length) return e('p',{class:'owner-empty'},emptyText);
  return e('div',{class:'owner-table-scroll',tabindex:'0','aria-label':'一覧を横にスクロール'},
    e('table',{class:'owner-table'},
      e('thead',{},e('tr',{},...headings.map(name=>e('th',{scope:'col'},name)))),
      e('tbody',{},...rows.map(cells=>e('tr',{},...cells.map(cell=>e('td',{},cell)))))));
}

function auditTable(items) {
  return table(['日時','対象','操作','理由'],items.map(item=>[
    formatted(item.at),e('div',{},e('b',{},auditKinds[item.kind] || item.kind),
      item.kind!=='owner' && item.target ? e('p',{class:'owner-excerpt'},item.target) : null),
    operations[item.code] || item.code, item.reason || '—'
  ]),'操作履歴はありません。');
}

function overview(data) {
  const cards = e('dl',{class:'owner-metrics'},...Object.entries(labels).flatMap(([key,label])=>
    data.metrics?.[key]===undefined ? [] : [e('div',{class:'owner-metric'},e('dt',{},label),
      e('dd',{},counter.format(data.metrics[key])))]));
  return e('div',{},cards,e('section',{class:'owner-panel'},
    e('h2',{class:'owner-panel-heading'},'最近の操作'),auditTable(data.recent || [])));
}

function changeControl(item) {
  if(view==='reports') {
    const resolved = item.status==='resolved';
    const title = resolved?'通報を再開':'通報を対応済みにする';
    return secondary(resolved?'再開':'対応済みにする',()=>askChange(item,title,{status:resolved?'open':'resolved'}));
  }
  const name = view==='groups'?'新規参加':view==='businesses'?'公式配信':'利用';
  const action = item.paused?'再開':'停止';
  return secondary(name+'を'+action,()=>askChange(item,name+'を'+action,{paused:!item.paused}),
    {'aria-label':entity(item)+'の'+name+'を'+action});
}

function listTable(section,items) {
  if (section==='audit') return auditTable(items);
  if (section==='reports') {
    return table(['通報日時','内容','状態','対応'],items.map(item=>[
      formatted(item.at),e('div',{},e('b',{},categories[item.category] || item.category),
        item.room ? e('p',{class:'owner-excerpt'},item.room) : null,
        item.reason ? e('p',{class:'owner-excerpt'},item.reason) : null,
        item.excerpt ? e('blockquote',{class:'owner-excerpt'},item.excerpt) : null),
      badge(item.status==='resolved'?'対応済み':'未対応',item.status!=='resolved'),changeControl(item)
    ]),'通報はありません。');
  }
  const config = {
    users:[['ニックネーム','認証','利用状態','操作'],item=>[providers[item.provider] || item.provider]],
    groups:[['グループ名','参加人数','新規参加','操作'],item=>[counter.format(item.members || 0)+'人']],
    businesses:[['アカウント名','グループ','公式個別チャット','配信状態','操作'],
      item=>[counter.format(item.groups || 0)+'件',counter.format(item.threads || 0)+'件']]
  }[section];
  const [headings, details] = config;
  return table(headings,items.map(item=>[
    entityLabel(item),...details(item),badge(item.paused?'停止中':'有効',item.paused),changeControl(item)
  ]),'該当する項目がありません。');
}

function listing(section,data) {
  const search=e('input',{type:'search','aria-label':views[section][0]+'を検索',maxlength:80,placeholder:'検索'});
  search.value=query;
  const submit=e('button',{type:'submit',class:'owner-primary'},'検索');
  const toolbar=e('form',{class:'owner-toolbar'},search,submit);
  toolbar.addEventListener('submit',event=>{
    event.preventDefault();
    query=search.value.trim();
    offset=0;
    void refresh();
  });
  const items=data.items || [];
  const pagination=e('div',{class:'owner-pagination'},
    secondary('前のページ',()=>{offset=Math.max(0,offset-rowsPerPage);void refresh();},{disabled:offset===0}),
    e('span',{},'ページ '+(Math.floor(offset/rowsPerPage)+1)),
    secondary('次のページ',()=>{offset+=rowsPerPage;void refresh();},{disabled:!data.more}));
  return e('section',{class:'owner-panel'},toolbar,listTable(section,items),pagination);
}

function inviteState(item) {
  if(item.status==='pending' && Number.isFinite(timestamp(item.expires)) && timestamp(item.expires)<=Date.now()) {
    return {key:'expired',label:'期限切れ'};
  }
  return {
    pending:{key:'pending',label:'招待中'},
    claimed:{key:'claimed',label:'登録済み'},
    revoked:{key:'revoked',label:'取消済み'},
    expired:{key:'expired',label:'期限切れ'}
  }[item.status] || {key:'unknown',label:'状態を確認'};
}

function inviteHistory(data) {
  const items=data?.items || [];
  const history=table(['Business名','発行日時','有効期限','状態','操作'],items.map(item=>{
    const state=inviteState(item);
    const details=e('div',{},e('b',{},item.name || '名称未設定'),
      item.reason?e('p',{class:'owner-excerpt'},item.reason):null);
    const action=state.key==='pending'
      ? secondary('招待を取り消す',()=>askChange(item,'Business招待を取り消す',{revoked:true},
        'business-invites',item.name || 'Business招待'),
        {'aria-label':(item.name || 'Business')+'の招待を取り消す'})
      : '—';
    return [details,formatted(item.created),formatted(item.expires),badge(state.label,state.key!=='claimed'),action];
  }),'発行済みのBusiness招待はありません。');
  const pagination=inviteOffset || data?.more ? e('nav',{class:'owner-pagination','aria-label':'Business招待のページ'},
    secondary('前の招待一覧',()=>{inviteOffset=Math.max(0,inviteOffset-rowsPerPage);void refresh();},
      {disabled:inviteOffset===0}),
    e('span',{},'ページ '+(Math.floor(inviteOffset/rowsPerPage)+1)),
    secondary('次の招待一覧',()=>{inviteOffset+=rowsPerPage;void refresh();},{disabled:!data?.more})) : null;
  return e('section',{class:'owner-panel owner-invite-history'},
    e('h2',{class:'owner-panel-heading'},'Business招待の履歴'),history,pagination);
}

function businessListing(data,invites) {
  if(ownerSession?.demo)return listing('businesses',data);
  const inviteButton=e('button',{type:'button',class:'owner-primary',click:openInviteDialog},'Businessを招待');
  const tools=e('section',{class:'owner-panel owner-business-tools'},
    e('div',{},e('h2',{},'Businessの開設'),
      e('p',{},'初回オーナー専用の非公開招待URLを発行します。サイト運営者はBusinessのメンバーにはなりません。')),
    inviteButton);
  return e('div',{class:'owner-business-stack'},tools,inviteHistory(invites),listing('businesses',data));
}

function recoveryUrlError(value,label) {
  if(!value)return '';
  try {
    const url=new URL(value);
    if(url.protocol!=='https:')return label+'は https:// から始まる公開URLを入力してください。';
    return '';
  } catch {
    return label+'をURLの形式で入力してください。';
  }
}

function recoverySettings(data) {
  let revision=Number.isFinite(Number(data?.revision))?Number(data.revision):0;
  let busy=false;
  let refreshRequired=false;
  const line=e('input',{id:'owner-recovery-line',name:'officialLineUrl',type:'url',inputmode:'url',
    autocomplete:'url',maxlength:2048,placeholder:'https://line.me/...'});
  const status=e('input',{id:'owner-recovery-status',name:'statusUrl',type:'url',inputmode:'url',
    autocomplete:'url',maxlength:2048,placeholder:'https://status.example.com'});
  line.value=data?.officialLineUrl || '';
  status.value=data?.statusUrl || '';
  const currentLine=e('dd',{},'設定なし');
  const currentStatus=e('dd',{},'設定なし');
  const conflict=e('aside',{class:'owner-recovery-conflict',hidden:true,'aria-label':'現在公開されている設定'},
    e('h3',{},'別の画面で公開された内容'),
    e('dl',{},e('div',{},e('dt',{},'緊急連絡用LINE'),currentLine),
      e('div',{},e('dt',{},'障害情報ページ'),currentStatus)));
  const feedback=e('p',{class:'owner-recovery-feedback',role:'status','aria-live':'polite',hidden:true});
  const checkCurrent=e('button',{type:'button',class:'owner-secondary',hidden:true},'現在の公開設定を確認');
  const submit=e('button',{type:'submit',class:'owner-primary'},'公開設定を保存');
  const form=e('form',{class:'owner-recovery-form',novalidate:true},
    e('div',{class:'owner-recovery-field'},
      e('label',{for:'owner-recovery-line'},'緊急連絡用LINEのURL（任意）'),line,
      e('p',{class:'owner-field-note'},'希望した利用者がリンク先で友だち追加できます。連絡を希望する利用者向けの任意案内です。')),
    e('div',{class:'owner-recovery-field'},
      e('label',{for:'owner-recovery-status'},'外部の障害情報ページ（任意）'),status,
      e('p',{class:'owner-field-note'},'このサイトとは別に公開している、障害や復旧状況の案内ページを指定します。')),
    conflict,
    feedback,
    e('div',{class:'owner-recovery-actions'},checkCurrent,submit));
  const showCurrent=latest=>{
    if(!Number.isFinite(Number(latest?.revision)))return false;
    revision=Number(latest.revision);
    currentLine.textContent=latest.officialLineUrl || '設定なし';
    currentStatus.textContent=latest.statusUrl || '設定なし';
    conflict.hidden=false;
    return true;
  };
  checkCurrent.addEventListener('click',async()=>{
    if(busy)return;
    const sequence=++recoverySequence;
    busy=true;
    line.disabled=status.disabled=checkCurrent.disabled=true;
    message(feedback,'現在の公開設定を確認しています。');
    try {
      const latest=await api('/api/owner/recovery');
      if(sequence!==recoverySequence || view!=='recovery' || !form.isConnected)return;
      if(!showCurrent(latest))throw new Error('現在の公開設定を確認できませんでした。');
      refreshRequired=false;
      checkCurrent.hidden=true;
      message(feedback,'入力内容は保持しています。現在公開されている内容と見比べて保存してください。',true);
    } catch(error) {
      if(sequence===recoverySequence && form.isConnected)message(feedback,error.message,true);
    } finally {
      if(sequence===recoverySequence && form.isConnected) {
        busy=false;
        line.disabled=status.disabled=checkCurrent.disabled=false;
        submit.disabled=refreshRequired;
      }
    }
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy)return;
    const officialLineUrl=line.value.trim();
    const statusUrl=status.value.trim();
    const invalid=recoveryUrlError(officialLineUrl,'緊急連絡用LINEのURL') ||
      recoveryUrlError(statusUrl,'障害情報ページのURL');
    if(invalid) {
      message(feedback,invalid,true);
      (recoveryUrlError(officialLineUrl,'') ? line : status).focus();
      return;
    }
    const sequence=++recoverySequence;
    busy=true;
    line.disabled=status.disabled=submit.disabled=true;
    submit.textContent='保存しています…';
    message(feedback,'公開設定を保存しています。');
    try {
      const result=await api('/api/owner/recovery','PUT',{officialLineUrl,statusUrl,revision});
      if(sequence!==recoverySequence || view!=='recovery' || !form.isConnected)return;
      revision=Number.isFinite(Number(result.revision))?Number(result.revision):revision;
      line.value=result.officialLineUrl ?? officialLineUrl;
      status.value=result.statusUrl ?? statusUrl;
      conflict.hidden=true;
      refreshRequired=false;
      checkCurrent.hidden=true;
      message(feedback,'公開設定を保存しました。ログイン画面と利用者設定に反映されます。');
    } catch(error) {
      if(sequence!==recoverySequence || view!=='recovery' || !form.isConnected)return;
      if(error.status===409) {
        let refreshed=false;
        try {
          const latest=await api('/api/owner/recovery');
          if(sequence!==recoverySequence || view!=='recovery' || !form.isConnected)return;
          refreshed=showCurrent(latest);
        } catch {
          // 入力内容を優先して保持し、次回の明示的な再読込に任せる。
        }
        refreshRequired=!refreshed;
        checkCurrent.hidden=refreshed;
        message(feedback,refreshed?
          '別の画面で設定が更新されました。入力内容は保持しています。現在公開されている内容と見比べ、もう一度「公開設定を保存」を押すと、この内容で更新します。':
          '別の画面で設定が更新されました。入力内容は保持していますが、現在の公開設定を取得できませんでした。確認してから保存してください。',true);
      } else {
        message(feedback,error.message,true);
      }
    } finally {
      if(sequence===recoverySequence && form.isConnected) {
        busy=false;
        line.disabled=status.disabled=false;
        submit.disabled=refreshRequired;
        submit.textContent='公開設定を保存';
      }
    }
  });
  return e('section',{class:'owner-panel owner-recovery-panel'},
    e('div',{class:'owner-recovery-intro'},
      e('h2',{},'サービス外でもつながれる連絡先'),
      e('p',{},'保存したURLはログイン画面と利用者設定に公開されます。認証情報としては使用せず、ログイン方法にも影響しません。'),
      e('p',{class:'owner-recovery-clear'},'案内を取り下げる場合は、対象の欄を空にして「公開設定を保存」を押してください。')),
    form);
}

function resetInviteDialog() {
  $('owner-invite-form').reset();
  $('owner-invite-fields').hidden=false;
  $('owner-invite-result').hidden=true;
  $('owner-invite-url').value='';
  $('owner-invite-expiry').textContent='';
  $('owner-invite-copy-status').textContent='';
  message($('owner-invite-error'),'');
  $('owner-invite-cancel').hidden=false;
  $('owner-invite-submit').hidden=false;
  $('owner-invite-close').hidden=true;
  $('owner-invite-cancel').disabled=false;
  $('owner-invite-submit').disabled=false;
}

function openInviteDialog() {
  if(ownerSession?.demo || !ownerSession?.me)return;
  resetInviteDialog();
  $('owner-invite-dialog').showModal();
  $('owner-invite-name').focus();
}

function closeInviteDialog(force=false) {
  if(inviteBusy && !force)return;
  inviteSequence++;
  inviteBusy=false;
  const dialog=$('owner-invite-dialog');
  if(dialog.open)dialog.close();
  resetInviteDialog();
}

async function refresh() {
  const selected=view;
  const sequence=++requestSequence;
  const container=$('owner-content');
  const loadPath='/api/owner/'+selected+(['overview','recovery'].includes(selected)?'':'?'+new URLSearchParams({q:query,offset:String(offset)}));
  $('owner-refresh').disabled=true;
  try {
    const includeInvites=selected==='businesses' && ownerSession?.me && !ownerSession.demo;
    const [data,invites]=await Promise.all([api(loadPath),
      includeInvites?api('/api/owner/business-invites?offset='+inviteOffset):null]);
    if(sequence!==requestSequence)return;
    container.replaceChildren(selected==='overview'?overview(data):selected==='recovery'?recoverySettings(data):
      selected==='businesses'?businessListing(data,invites):listing(selected,data));
  } catch(error) {
    if(sequence===requestSequence) {
      container.replaceChildren(e('p',{class:'owner-error',role:'alert'},error.message));
      if(error.status===401) void start();
    }
  } finally {
    if(sequence===requestSequence) $('owner-refresh').disabled=false;
  }
}

function choose(next) {
  if(!Object.hasOwn(views,next)) next='overview';
  view=next;
  recoverySequence++;
  query='';
  offset=0;
  inviteOffset=0;
  for(const item of menu) {
    if(item.dataset.view===view) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  $('owner-title').textContent=views[view][0];
  $('owner-description').textContent=views[view][1];
  $('owner-content').replaceChildren(e('p',{class:'owner-empty'},'読み込み中…'));
  message($('owner-status'),'');
  void refresh();
}

function askChange(item,title,value,section=view,targetLabel) {
  pendingAction={section,id:item.id,value};
  $('owner-dialog-title').textContent=title;
  const target=targetLabel || (view==='reports' ? categories[item.category] || item.category : entity(item));
  $('owner-confirm-target').textContent=target+'（ID '+item.id+'）';
  $('owner-reason').value='';
  message($('owner-dialog-error'),'');
  $('owner-dialog').showModal();
  $('owner-reason').focus();
}

async function start() {
  try {
    const session=await api('/api/owner/session');
    ownerSession=session;
    $('owner-shell').hidden=!session.me;
    $('owner-auth').hidden=!!session.me;
    $('owner-mode').hidden=!session.demo;
    if(session.me) {
      choose('overview');
      return;
    }
    requestSequence++;
    closeInviteDialog(true);
    if($('owner-dialog').open)$('owner-dialog').close();
    const login=$('owner-login');
    login.hidden=!session.demo && !session.googleAvailable;
    login.textContent=session.demo?'テスト管理画面を開く':'Googleでログイン';
    $('owner-auth-info').textContent=session.demo?'テスト用データで管理機能を確認できます。':
      session.googleAvailable?'サイト運営者に登録されたGoogleアカウントでログインします。':'管理用ログインの設定を確認してください。';
    login.onclick=async()=>{
      login.disabled=true;
      message($('owner-auth-error'),'');
      try {
        if(session.demo) {
          await api('/api/owner/demo','POST',{});
          await start();
        }else {
          const {location:destination}=await api('/auth/google/start','POST',{siteOwner:true});
          const target=new URL(destination);
          if(target.origin!=='https://accounts.google.com') throw new Error('Googleの認証先を確認できませんでした。');
          location.assign(target.href);
        }
      }catch(error){message($('owner-auth-error'),error.message,true);}
      finally{login.disabled=false;}
    };
    if(new URLSearchParams(location.search).has('login')) {
      message($('owner-auth-error'),'サイト運営者としてログインできませんでした。Googleアカウントを確認してください。',true);
      history.replaceState(null,'',location.pathname);
    }
  }catch(error){message($('owner-auth-error'),error.message,true);}
}

for(const item of menu)item.onclick=()=>choose(item.dataset.view);
$('owner-refresh').onclick=()=>void refresh();
$('owner-logout').onclick=async()=>{
  try {
    await api('/api/owner/logout','POST',{});
    requestSequence++;
    closeInviteDialog(true);
    $('owner-content').replaceChildren();
    await start();
  }catch(error){message($('owner-status'),error.message,true);}
};
$('owner-cancel').onclick=()=>$('owner-dialog').close();
$('owner-dialog').addEventListener('cancel',event=>{if(mutationBusy)event.preventDefault();});
$('owner-invite-cancel').onclick=()=>closeInviteDialog();
$('owner-invite-close').onclick=()=>closeInviteDialog();
$('owner-invite-dialog').addEventListener('cancel',event=>{
  if(inviteBusy)event.preventDefault();
  else closeInviteDialog();
});
$('owner-invite-copy').onclick=async()=>{
  const url=$('owner-invite-url').value;
  if(!url)return;
  try {
    await navigator.clipboard.writeText(url);
    $('owner-invite-copy-status').textContent='Business招待URLをコピーしました。';
  } catch {
    $('owner-invite-url').focus();
    $('owner-invite-url').select();
    $('owner-invite-copy-status').textContent='URLを選択しました。コピー操作を行ってください。';
  }
};
$('owner-invite-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(inviteBusy)return;
  const name=$('owner-invite-name').value.trim();
  const reason=$('owner-invite-reason').value.trim();
  if(!name || !reason){message($('owner-invite-error'),'Business名と発行理由を入力してください。',true);return;}
  const sequence=++inviteSequence;
  inviteBusy=true;
  $('owner-invite-cancel').disabled=$('owner-invite-submit').disabled=true;
  message($('owner-invite-error'),'');
  try {
    const result=await api('/api/owner/business-invites','POST',{name,reason});
    if(sequence!==inviteSequence || !$('owner-invite-dialog').open)return;
    $('owner-invite-url').value=result.url || '';
    $('owner-invite-expiry').textContent='有効期限　'+formatted(result.expires);
    $('owner-invite-fields').hidden=true;
    $('owner-invite-result').hidden=false;
    $('owner-invite-cancel').hidden=$('owner-invite-submit').hidden=true;
    $('owner-invite-close').hidden=false;
    message($('owner-status'),'Business招待URLを発行しました。');
    $('owner-invite-url').focus();
    inviteOffset=0;
    void refresh();
  }catch(error){
    if(sequence===inviteSequence)message($('owner-invite-error'),error.message,true);
  }finally{
    if(sequence===inviteSequence) {
      inviteBusy=false;
      $('owner-invite-cancel').disabled=$('owner-invite-submit').disabled=false;
    }
  }
});
$('owner-confirm-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(mutationBusy || !pendingAction)return;
  const {section,id,value}=pendingAction;
  const reason=$('owner-reason').value.trim();
  if(!reason){message($('owner-dialog-error'),'操作理由を入力してください。',true);return;}
  mutationBusy=true;
  $('owner-apply').disabled=$('owner-cancel').disabled=true;
  message($('owner-dialog-error'),'');
  try {
    await api('/api/owner/'+section+'/'+encodeURIComponent(id),'PATCH',{...value,reason});
    $('owner-dialog').close();
    message($('owner-status'),'変更を保存しました。');
    await refresh();
  }catch(error){message($('owner-dialog-error'),error.message,true);}
  finally{mutationBusy=false;$('owner-apply').disabled=$('owner-cancel').disabled=false;}
});
if(demoPath) document.querySelector('.owner-auth-card a').href='/demo';
void start();
