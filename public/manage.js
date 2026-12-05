const demo=location.pathname.startsWith('/demo/');
const apiRoot=demo?'/demo/api/manage':'/api/manage';
const home=demo?'/demo':'/';
const state={session:null,accounts:[],selected:null,detail:null,view:'groups',thread:null,invite:null};
const $=id=>document.getElementById(id);
const el=(tag,attrs={},...children)=>{
  const out=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs)){
    if(value===undefined||value===null||value===false)continue;
    if(key==='class')out.className=value;
    else if(key==='click')out.addEventListener('click',value);
    else out.setAttribute(key,value===true?'':value);
  }
  out.append(...children.filter(value=>value!==undefined&&value!==null&&value!==false));
  return out;
};
const tx=(tag,value,attrs={})=>el(tag,attrs,document.createTextNode(value??''));
async function api(path,method='GET',body){
  const options={method,credentials:'same-origin',headers:{Accept:'application/json'}};
  if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  const response=await fetch(apiRoot+path,options);
  const data=response.status===204?null:await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data?.error||'操作を完了できませんでした。');
  return data;
}
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>{$('toast').hidden=true;},3600);}
function busy(form,value){for(const control of form.elements)control.disabled=value;}
function fail(host,error){host.textContent=error.message||'操作を完了できませんでした。';host.hidden=false;}
function route(){
  const params=new URLSearchParams(location.hash.slice(1));
  return{account:params.get('account'),view:params.get('view')};
}
function saveRoute(account,view=state.view){
  const params=new URLSearchParams();
  if(account)params.set('account',account);
  params.set('view',view);
  const hash='#'+params.toString();
  if(location.hash!==hash)history.replaceState(null,'',hash);
}
function clearInviteFragment(){
  history.replaceState(null,'',location.pathname+location.search);
}
function showLogin(){
  state.invite=null;
  $('auth-title').textContent='運営者ログイン';
  $('auth-description').textContent='運営者として登録したメールアドレスでログインします。';
  $('invite-registration').hidden=true;
  $('auth-form').hidden=!!state.session?.demo;
  $('auth-error').hidden=true;
  if(!state.session?.demo)$('auth-email').focus();
}
async function authSubmit(event){
  event.preventDefault();const form=event.currentTarget;$('auth-error').hidden=true;busy(form,true);
  try{
    const data={email:$('auth-email').value.trim(),password:$('auth-password').value};
    await api('/login','POST',data);
    await start();
  }catch(error){fail($('auth-error'),error);}finally{busy(form,false);}
}
async function registerSubmit(event){
  event.preventDefault();const form=event.currentTarget;$('auth-error').hidden=true;busy(form,true);
  try{
    if(!state.invite)throw new Error('この招待リンクは利用できません。');
    await api('/register','POST',{
      email:$('register-email').value.trim(),password:$('register-password').value,invite:state.invite
    });
    state.invite=null;
    await start();
  }catch(error){fail($('auth-error'),error);}finally{busy(form,false);}
}
async function verifyInviteFromHash(){
  if(demo||state.session?.me)return;
  const invite=new URLSearchParams(location.hash.slice(1)).get('invite');
  if(!invite)return;
  clearInviteFragment();
  try{
    await api('/invitation','POST',{invite});
    state.invite=invite;
    $('auth-title').textContent='招待された運営者の登録';
    $('auth-description').textContent='招待を受けた方だけが、この画面から運営者アカウントを作成できます。';
    $('auth-form').hidden=true;
    $('invite-registration').hidden=false;
    $('auth-error').hidden=true;
    $('register-email').focus();
  }catch(error){
    showLogin();
    fail($('auth-error'),error);
  }
}
function renderAuth(){
  $('console').hidden=true;$('auth').hidden=false;$('demo-start').hidden=!state.session.demo;
  showLogin();
  if(state.session.demo){
    $('auth-title').textContent='運営画面を体験';
    $('auth-description').textContent='体験用の運営アカウントで、グループと公式個別対応を試せます。';
    $('demo-login').focus();
  }
}
const role=value=>({owner:'オーナー',admin:'管理者',agent:'担当'})[value]||'運営';
const initial=value=>Array.from((value||'運').trim())[0]||'運';
function renderAccounts(){
  $('account-list').replaceChildren(...state.accounts.map(account=>{
    const button=el('button',{type:'button',class:'account-choice'+(account.id===state.selected?' active':''),
      'aria-current':account.id===state.selected?'page':undefined,click:()=>selectAccount(account.id)});
    button.append(tx('span',initial(account.name),{class:'account-avatar','aria-hidden':'true'}),
      el('span',{class:'account-copy'},tx('b',account.name),tx('small',(account.members??0)+'人が登録')),
      tx('span',role(account.role),{class:'account-role'}));
    return button;
  }));
}
async function loadAccounts(){
  const data=await api('/accounts');state.accounts=Array.isArray(data.accounts)?data.accounts:[];
  const requested=route().account;
  state.selected=state.accounts.find(item=>item.id===requested)?.id||state.accounts[0]?.id||null;
  renderAccounts();
  if(state.selected)await selectAccount(state.selected,false);else noAccounts();
}
function noAccounts(){
  $('empty-workspace').replaceChildren(tx('span','◇',{class:'empty-symbol','aria-hidden':'true'}),
    tx('h2','最初の運営アカウントを作成'),tx('p','名称を決めると、グループや公式個別対応を管理できます。'),
    el('button',{type:'button',class:'primary-button',click:accountDialog},document.createTextNode('運営アカウントを作成')));
  $('empty-workspace').hidden=false;$('account-workspace').hidden=true;
}
async function selectAccount(id,write=true){
  if(!state.accounts.some(item=>item.id===id))return;
  closeDialog();
  state.selected=id;state.thread=null;state.detail=null;if(write)saveRoute(id);renderAccounts();
  $('console').classList.remove('menu-open');$('mobile-menu').setAttribute('aria-expanded','false');
  $('account-workspace').hidden=true;$('empty-workspace').hidden=false;
  $('empty-workspace').replaceChildren(tx('p','運営アカウントを読み込んでいます…',{class:'loading'}));
  try{
    const detail=await api('/accounts/'+encodeURIComponent(id));if(state.selected!==id)return;
    state.detail=detail;
    const account=state.accounts.find(item=>item.id===id);
    if(account)account.members=detail.account.members;
    renderAccounts();$('empty-workspace').hidden=true;$('account-workspace').hidden=false;renderDetail();
  }catch(error){if(state.selected===id)$('empty-workspace').replaceChildren(tx('p',error.message,{class:'error-message'}));}
}
function setView(view,write=true){
  if(!['groups','threads','members'].includes(view))view='groups';
  state.view=view;if(write)saveRoute(state.selected,view);
  for(const tab of $('section-tabs').querySelectorAll('button')){
    if(tab.dataset.view===view)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
  renderContent();
}
function renderDetail(){
  const detail=state.detail;
  $('account-name').textContent=detail.account.name;
  $('account-summary').textContent=role(detail.account.role)+'として管理中 · 登録 '+(detail.account.members??0)+'人';
  $('group-count').textContent=detail.groups?.length??0;
  $('thread-count').textContent=detail.threads?.length??0;
  $('member-count').textContent=detail.account.members??0;
  setView(['groups','threads','members'].includes(route().view)?route().view:'groups',false);
}
const heading=(title,description)=>el('div',{class:'content-head'},tx('h3',title),tx('p',description));
const empty=(title,description)=>el('div',{class:'empty-list'},el('div',{},tx('b',title),tx('span',description)));
function groupsView(){
  const groups=state.detail.groups||[];
  const list=groups.length?el('div',{class:'card-list'},...groups.map(group=>{
    const card=el('div',{class:'item-card'});
    card.append(tx('span','#',{class:'item-icon','aria-hidden':'true'}),
      el('span',{class:'item-copy'},tx('b',group.title),tx('small',group.description||'説明はありません')),
      el('span',{class:'item-meta'},group.locked?tx('span','パスワード',{class:'lock-badge'}):tx('span','誰でも参加'),tx('span',(group.members??0)+'人'),
        el('button',{type:'button',class:'secondary-button',click:()=>openThread(group,'group')},document.createTextNode('会話を開く')),
        el('button',{type:'button',class:'secondary-button',click:()=>inviteDialog(group)},document.createTextNode('招待'))));
    return card;
  })):empty('グループはまだありません','グループを作成すると、招待URLを発行できます。');
  $('content').replaceChildren(heading('グループ','カードを選ぶと招待URLとQRコードを確認できます。'),list);
}
function threadsView(){
  const threads=state.detail.threads||[];
  const list=threads.length?el('div',{class:'card-list'},...threads.map(thread=>{
    const button=el('button',{type:'button',class:'item-card',click:()=>openThread(thread)});
    button.append(tx('span',initial(thread.title),{class:'item-icon thread','aria-hidden':'true'}),
      el('span',{class:'item-copy'},tx('b',thread.title),tx('small',thread.unread?('未読 '+thread.unread+'件'):'公式個別対応')),
      el('span',{class:'item-meta'},tx('span',(thread.members??1)+'人'),thread.unread?tx('span',String(thread.unread),{class:'unread-badge'}):null));
    return button;
  })):empty('公式個別対応はありません','ユーザーから公式アカウントへ届いた会話がここに表示されます。');
  $('content').replaceChildren(heading('公式個別対応','運営チームで共有する公式アカウント宛ての会話です。'),list);
}
function membersView(){
  const count=state.detail.account.members??0;
  $('content').replaceChildren(heading('登録人数','この運営アカウントのグループ参加者と公式個別対応の利用者を重複なく数えます。'),
    el('div',{class:'member-total'},tx('b',String(count)),tx('span','人')),
    tx('p','一般ユーザー同士のダイレクトメッセージは、登録人数の集計にも管理画面にも含まれません。',{class:'privacy-card'}));
}
function renderContent(){if(!state.detail)return;if(state.view==='threads')threadsView();else if(state.view==='members')membersView();else groupsView();}
function openDialog(title,...children){
  $('dialog-title').textContent=title;$('dialog-body').replaceChildren(...children);
  if(!$('dialog').open)$('dialog').showModal();$('dialog-body').querySelector('input,textarea,button')?.focus();
}
function closeDialog(){if($('dialog').open)$('dialog').close();}
function accountDialog(){
  const name=el('input',{type:'text',maxlength:'50',required:true,placeholder:'例　TowaNote 公式'});
  const form=el('form',{class:'stack'},el('label',{},document.createTextNode('運営アカウント名'),name));
  form.append(el('div',{class:'dialog-actions'},el('button',{type:'button',class:'secondary-button',click:closeDialog},document.createTextNode('キャンセル')),el('button',{type:'submit',class:'primary-button'},document.createTextNode('作成'))));
  form.addEventListener('submit',async event=>{
    event.preventDefault();busy(form,true);
    try{const result=await api('/accounts','POST',{name:name.value.trim()});closeDialog();await loadAccounts();if(result?.account?.id)await selectAccount(result.account.id);toast('運営アカウントを作成しました。');}
    catch(error){toast(error.message);busy(form,false);}
  });
  openDialog('運営アカウントを作成',form);
}
function groupDialog(){
  const accountId=state.selected;
  const title=el('input',{type:'text',maxlength:'50',required:true});
  const description=el('textarea',{maxlength:'240'});
  const open=el('input',{type:'radio',name:'access',value:'open',checked:true});
  const locked=el('input',{type:'radio',name:'access',value:'password'});
  const password=el('input',{type:'password',minlength:'8',maxlength:'200',autocomplete:'new-password',disabled:true});
  const passwordField=el('label',{hidden:true},document.createTextNode('参加パスワード'),password);
  const form=el('form',{class:'stack'},el('label',{},document.createTextNode('グループ名'),title),el('label',{},document.createTextNode('説明'),description),
    tx('span','参加方法',{class:'field'}),el('div',{class:'choice-row'},
      el('label',{class:'choice'},open,el('span',{},tx('b','誰でも参加'),tx('small','招待URLを開いたユーザーが参加できます。'))),
      el('label',{class:'choice'},locked,el('span',{},tx('b','パスワード付き'),tx('small','URLとパスワードの両方が必要です。')))),passwordField);
  const sync=()=>{password.disabled=!locked.checked;password.required=locked.checked;passwordField.hidden=!locked.checked;};
  open.addEventListener('change',sync);locked.addEventListener('change',sync);
  form.addEventListener('submit',async event=>{
    event.preventDefault();busy(form,true);
    try{await api('/accounts/'+encodeURIComponent(accountId)+'/groups','POST',{title:title.value.trim(),description:description.value.trim(),password:locked.checked?password.value:''});closeDialog();if(state.selected===accountId)await selectAccount(accountId,false);toast('グループを作成しました。');}
    catch(error){toast(error.message);busy(form,false);}
  });
  form.append(el('div',{class:'dialog-actions'},el('button',{type:'button',class:'secondary-button',click:closeDialog},document.createTextNode('キャンセル')),el('button',{type:'submit',class:'primary-button'},document.createTextNode('作成'))));
  openDialog('グループを作成',form);
}
async function inviteDialog(group){
  const accountId=state.selected;
  openDialog(group.title,tx('p','招待URLを準備しています…',{class:'loading'}));
  try{
    const path='/accounts/'+encodeURIComponent(accountId)+'/groups/'+encodeURIComponent(group.id);
    const invite=await api(path+'/invite','POST',{});
    if(state.selected!==accountId)return;
    showInvite(group,path,invite);
  }catch(error){$('dialog-body').replaceChildren(tx('p',error.message,{class:'error-message'}));}
}
function showInvite(group,path,invite){
    const url=el('input',{type:'url',readonly:true,value:invite.url});
    const copy=el('button',{type:'button',class:'secondary-button',click:async()=>{
      try{await navigator.clipboard.writeText(invite.url);}catch{url.select();document.execCommand('copy');}toast('招待URLをコピーしました。');
    }},document.createTextNode('コピー'));
    const content=[tx('p',invite.locked?'参加時にパスワードの入力が必要です。':'このURLを開くとグループへ参加できます。'),el('div',{class:'invite-url'},url,copy)];
    content.push(invite.qr?el('img',{class:'qr-image',src:invite.qr,alt:'招待URLのQRコード'}):tx('p','QRコードは招待URLと一緒に生成されます。',{class:'form-note'}));
    if(['owner','admin'].includes(state.detail.account.role)){
      const password=el('input',{type:'password',minlength:'8',maxlength:'200',autocomplete:'new-password',placeholder:'8文字以上'});
      const change=el('button',{type:'button',class:'secondary-button'},document.createTextNode(invite.locked?'誰でも参加へ変更':'パスワードを設定'));
      const rotate=el('button',{type:'button',class:'secondary-button'},document.createTextNode('招待URLを再発行'));
      const controls=el('div',{class:'stack'},tx('span','参加方法の管理',{class:'field'}));
      if(!invite.locked)controls.append(el('label',{},document.createTextNode('新しい参加パスワード'),password));
      controls.append(el('div',{class:'dialog-actions'},change,rotate));
      change.addEventListener('click',async()=>{
        if(!invite.locked&&password.value.length<8){toast('パスワードは8文字以上で入力してください。');password.focus();return;}
        change.disabled=true;
        try{const next=await api(path+'/access','PATCH',{access:invite.locked?'open':'password',password:invite.locked?'':password.value});group.locked=next.locked;showInvite(group,path,next);toast('参加方法を変更しました。');}
        catch(error){toast(error.message);change.disabled=false;}
      });
      rotate.addEventListener('click',async()=>{
        rotate.disabled=true;
        try{const next=await api(path+'/access','PATCH',{access:invite.locked?'password':'open',rotate:true});showInvite(group,path,next);toast('招待URLを再発行しました。');}
        catch(error){toast(error.message);rotate.disabled=false;}
      });
      content.push(controls);
    }
    $('dialog-body').replaceChildren(el('div',{class:'invite-box'},...content));
}
async function operatorInvite(){
  const accountId=state.selected;
  openDialog('運営者を招待',tx('p','招待リンクを発行しています…',{class:'loading'}));
  try{
    const invite=await api('/accounts/'+encodeURIComponent(accountId)+'/invites','POST',{});
    if(state.selected!==accountId)return;
    const expires=invite.expires?new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short'}).format(invite.expires):'期限あり';
    const url=el('input',{type:'url',readonly:true,value:invite.url,'aria-label':'運営者招待URL'});
    const copy=el('button',{type:'button',class:'primary-button',click:async()=>{
      try{await navigator.clipboard.writeText(invite.url);}catch{url.select();document.execCommand('copy');}
      toast('招待URLをコピーしました。');
    }},document.createTextNode('URLをコピー'));
    $('dialog-body').replaceChildren(el('div',{class:'invite-box'},
      tx('p','招待する運営者へ、このURLを安全な方法で伝えてください。リンクは一度だけ登録に使えます。'),
      el('div',{class:'invite-url'},url,copy),tx('small','有効期限　'+expires)));
  }catch(error){$('dialog-body').replaceChildren(tx('p',error.message,{class:'error-message'}));}
}
async function openThread(thread,kind='thread'){
  const accountId=state.selected;
  state.thread=thread.id;$('content').replaceChildren(tx('p','会話を読み込んでいます…',{class:'loading'}));
  try{
    const data=await api('/accounts/'+encodeURIComponent(accountId)+'/conversations/'+encodeURIComponent(thread.id));
    if(state.thread!==thread.id||state.selected!==accountId)return;
    const messages=el('div',{class:'message-list'},...(data.rows||[]).map(row=>el('article',{class:'message'+(row.official?' official':'')},tx('div',row.name+' · '+new Intl.DateTimeFormat('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(row.at),{class:'message-meta'}),tx('p',row.body))));
    if(!(data.rows||[]).length)messages.append(empty('メッセージはありません','新しい問い合わせを待っています。'));
    const body=el('textarea',{maxlength:'4000',required:true,'aria-label':'返信メッセージ'});
    const form=el('form',{class:'reply-form'},body,el('button',{type:'submit',class:'primary-button'},document.createTextNode('送信')));
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(!body.value.trim())return;busy(form,true);
      try{await api('/accounts/'+encodeURIComponent(accountId)+'/conversations/'+encodeURIComponent(thread.id),'POST',{body:body.value.trim()});if(state.selected===accountId)await openThread(thread,kind);}
      catch(error){toast(error.message);busy(form,false);}
    });
    const head=el('header',{class:'conversation-head'},el('button',{type:'button','aria-label':'一覧へ戻る',click:kind==='group'?groupsView:threadsView},document.createTextNode('←')),el('div',{},tx('b',thread.title),tx('small',kind==='group'?'グループチャット':'公式個別対応')));
    $('content').replaceChildren(el('section',{class:'conversation-view'},head,messages,form));messages.scrollTop=messages.scrollHeight;body.focus();
  }catch(error){$('content').replaceChildren(tx('p',error.message,{class:'error-message'}));}
}
async function start(){
  state.session=await api('/session');
  if(!state.session.me){renderAuth();await verifyInviteFromHash();return;}
  if(new URLSearchParams(location.hash.slice(1)).has('invite'))clearInviteFragment();
  $('auth').hidden=true;$('console').hidden=false;$('operator-email').textContent=state.session.me.email;await loadAccounts();
}
$('auth-form').addEventListener('submit',authSubmit);
$('register-form').addEventListener('submit',registerSubmit);
$('invite-cancel').addEventListener('click',showLogin);
$('demo-login').addEventListener('click',async()=>{try{await api('/demo','POST',{});await start();}catch(error){fail($('auth-error'),error);}});
$('logout').addEventListener('click',async()=>{await api('/logout','POST',{});location.replace(demo?'/demo/manage':'/manage');});
$('new-account').addEventListener('click',accountDialog);
$('new-group').addEventListener('click',groupDialog);
$('invite-operator').addEventListener('click',operatorInvite);
$('dialog-close').addEventListener('click',closeDialog);
$('dialog').addEventListener('click',event=>{if(event.target===$('dialog'))closeDialog();});
$('mobile-menu').addEventListener('click',()=>{const open=$('console').classList.toggle('menu-open');$('mobile-menu').setAttribute('aria-expanded',String(open));});
for(const tab of $('section-tabs').querySelectorAll('button'))tab.addEventListener('click',()=>setView(tab.dataset.view));
addEventListener('hashchange',()=>{
  if(!state.session?.me){void verifyInviteFromHash();return;}
  const next=route();if(next.account&&next.account!==state.selected)void selectAccount(next.account,false);else if(next.view!==state.view)setView(next.view,false);
});
document.querySelectorAll('a[href="/"]').forEach(link=>link.href=home);
start().catch(error=>{$('auth').hidden=false;fail($('auth-error'),error);});
