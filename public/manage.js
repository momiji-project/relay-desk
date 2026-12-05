import { showBusinessConsole } from './business-console.js';
import { businessProfileEditor } from './business-profile.js';
import { findReaction, findSticker } from './stickers.js';
import { emojiPicker, insertEmoji } from './emoji-picker.js';
import { appearanceForm } from './appearance-ui.js';
import { closeGroupForm, roomVisibilityField } from './room-controls.js';
import { reactionArt, stickerArt, stickerPicker } from './sticker-ui.js';
import { attachmentAccept, attachmentFormatMessage, canonicalAttachmentType } from './attachment-formats.js';
import { attachmentMediaCard, generateAttachmentPreview, storeAttachmentPreview } from './attachment-preview.js';

const demo=location.pathname.startsWith('/demo/');
const apiRoot=demo?'/demo/api/manage':'/api/manage';
const home=demo?'/demo':'/';
const state={session:null,accounts:[],selected:null,detail:null,view:'groups',thread:null,invite:null,
  uploads:new Map(),pendingSends:new Map(),filters:{groups:{priority:''},threads:{priority:'',status:'all'}}};
const accountViews=['groups','threads','members','campaigns','menu','profile','settings'];
const workflowLabels={'':'未設定',new:'受付','in-progress':'対応中',waiting:'回答待ち',done:'完了'};
const priorities=[1,2,3,4,5];
let campaignAudience;
let contentRevision=0;
let inviteVerificationSequence=0;
let articlesDialogSequence=0;
const $=id=>document.getElementById(id);
const compactRail=matchMedia('(max-width:760px)');
function setAccountMenu(open) {
  const expanded=compactRail.matches && open;
  $('console').classList.toggle('menu-open',expanded);
  $('mobile-menu').setAttribute('aria-expanded',String(expanded));
  $('account-rail').inert=compactRail.matches && !expanded;
  $('account-rail').setAttribute('aria-hidden',String($('account-rail').inert));
  $('account-drawer-scrim').setAttribute('aria-hidden',String(!expanded));
}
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
const formatBytes=(size=0)=>size<1024?size+' B':size<1048576?Math.round(size/1024)+' KB':(size/1048576).toFixed(1)+' MB';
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
  inviteVerificationSequence++;
  state.invite=null;
  const sandbox=state.session?.demo;
  $('auth-title').textContent=sandbox?'運営テスト用ログイン':'運営者ログイン';
  $('auth-description').textContent=sandbox?'テスト用のグループと公式個別チャットを試せます。':'運営者として登録したメールアドレスでログインします。';
  $('auth-email-label').textContent=sandbox?'ユーザー名':'メールアドレス';
  $('auth-email').type=sandbox?'text':'email';
  $('auth-email').setCustomValidity('');
  $('auth-password').minLength=sandbox?4:12;
  $('invite-registration').hidden=true;
  $('test-login').hidden=!!sandbox;
  $('auth-form').hidden=false;
  $('auth-error').hidden=true;
  $('auth-email').focus();
}
async function authSubmit(event){
  event.preventDefault();const form=event.currentTarget;$('auth-error').hidden=true;busy(form,true);
  try{
    const identity=$('auth-email').value.trim();
    const password=$('auth-password').value;
    if(state.session?.demo)await api('/demo','POST',{username:identity,password});
    else await api('/login','POST',{email:identity,password});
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
  const sequence=++inviteVerificationSequence;
  state.invite=null;
  $('register-form').reset();
  $('invite-registration').hidden=true;
  $('auth-form').hidden=true;
  $('test-login').hidden=true;
  $('auth-error').hidden=true;
  $('auth-title').textContent='招待リンクを確認しています';
  $('auth-description').textContent='';
  clearInviteFragment();
  try{
    const verification=await api('/invitation','POST',{invite});
    if(sequence!==inviteVerificationSequence)return;
    state.invite=invite;
    $('auth-title').textContent='招待された運営者の登録';
    if(verification?.kind==='business-owner'){
      const expiresAt=Number.isFinite(Number(verification.expires))
        ? Number(verification.expires) : new Date(verification.expires).getTime();
      const expires=Number.isFinite(expiresAt)
        ? new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short'}).format(expiresAt) : '確認できません';
      $('auth-description').textContent='「'+(verification.businessName || '招待されたBusiness')+
        '」の初回オーナーとして登録します。招待の有効期限は'+expires+'です。';
    }else{
      $('auth-description').textContent='招待を受けた方だけが、この画面から運営者アカウントを作成できます。';
    }
    $('auth-form').hidden=true;
    $('invite-registration').hidden=false;
    $('test-login').hidden=true;
    $('auth-error').hidden=true;
    $('register-email').focus();
  }catch(error){
    if(sequence!==inviteVerificationSequence)return;
    showLogin();
    fail($('auth-error'),error);
  }
}
function renderAuth(){
  $('console').hidden=true;$('auth').hidden=false;
  showLogin();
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
  contentRevision++;
  if (state.selected!==id) state.filters={groups:{priority:''},threads:{priority:'',status:'all'}};
  closeDialog();
  state.selected=id;state.thread=null;state.detail=null;if(write)saveRoute(id);renderAccounts();
  setAccountMenu(false);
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
  if(!accountViews.includes(view))view='groups';
  state.view=view;if(write)saveRoute(state.selected,view);
  for(const tab of $('section-tabs').querySelectorAll('button')){
    if(tab.dataset.view===view)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
  renderContent();
}
function renderDetailCounts(detail){
  $('account-name').textContent=detail.account.name;
  $('account-summary').textContent=role(detail.account.role)+'として管理中 · 登録 '+(detail.account.members??0)+'人';
  $('group-count').textContent=detail.groups?.length??0;
  $('thread-count').textContent=detail.threads?.length??0;
  $('member-count').textContent=detail.account.members??0;
}
function renderDetail(){
  renderDetailCounts(state.detail);
  setView(route().view,false);
}
const heading=(title,description)=>el('div',{class:'content-head'},tx('h3',title),tx('p',description));
const empty=(title,description)=>el('div',{class:'empty-list'},el('div',{},tx('b',title),tx('span',description)));
const priorityOrder=(a,b)=>(b.priority || 3)-(a.priority || 3);
const priorityTag=thread=>tx('span','重要度 '+(thread.priority || 3),{class:'lock-badge'});
function overviewFilters(view){
  const filters=state.filters[view];
  const priority=el('select',{'aria-label':'重要度で絞り込む'},
    tx('option','すべての重要度',{value:''}),...priorities.map(value=>tx('option','重要度 '+value,{value})));
  priority.value=filters.priority;
  const refresh=()=>view==='groups'?groupsView():threadsView();
  priority.onchange=()=>{filters.priority=priority.value;refresh();};
  const followup=view==='threads' ? el('select',{'aria-label':'対応状況で絞り込む'},
    tx('option','すべての対応状況',{value:'all'}),...Object.entries(workflowLabels).map(([value,label])=>tx('option',label,{value}))) : null;
  if (followup) {
    followup.value=filters.status;
    followup.onchange=()=>{filters.status=followup.value;refresh();};
  }
  return el('div',{class:'business-workflow-strip'},priority,followup);
}
function writeOverview(...elements){
  const content=$('content');
  const focus=content.contains(document.activeElement)?document.activeElement:null;
  const label=focus?.getAttribute('aria-label');
  const row=focus?.closest('[data-overview-room]')?.dataset.overviewRoom;
  const control=focus?.textContent;
  content.replaceChildren(...elements);
  const next=label?[...content.querySelectorAll('[aria-label]')].find(item=>item.getAttribute('aria-label')===label):
    row?[...content.querySelectorAll('[data-overview-room]')].find(item=>item.dataset.overviewRoom===row):null;
  const child=next && row && [...next.querySelectorAll('button')].find(item=>item.textContent===control);
  (child || next)?.focus({preventScroll:true});
}
function groupsView(){
  const filter=state.filters.groups.priority;
  const groups=(state.detail.groups||[]).filter(item=>!filter || Number(filter)===(item.priority || 3)).sort(priorityOrder);
  const canManage=['owner','admin'].includes(state.detail.account.role);
  const list=groups.length?el('div',{class:'card-list'},...groups.map(group=>{
    const card=el('div',{class:'item-card','data-overview-room':group.id});
    card.append(tx('span','#',{class:'item-icon','aria-hidden':'true'}),
      el('span',{class:'item-copy'},tx('b',group.title),tx('small',group.description||'説明はありません')),
      el('span',{class:'item-meta group-card-actions'},priorityTag(group),group.closed?tx('span','解散済み',{class:'lock-badge'}):group.locked?tx('span','パスワード',{class:'lock-badge'}):tx('span','参加可'),tx('span',(group.members??0)+'人'),
        el('button',{type:'button',class:'secondary-button',click:()=>openThread(group,'group')},document.createTextNode('会話を開く')),
        el('button',{type:'button',class:'secondary-button',click:()=>articlesDialog(group)},document.createTextNode('作品案内')),
        canManage&&!group.closed?el('button',{type:'button',class:'secondary-button',click:()=>inviteDialog(group)},document.createTextNode('招待')):null));
    return card;
  })):filter ? empty('条件に一致するグループはありません','重要度を変えて検索してください。') :
    empty('グループはまだありません','グループを作成すると、招待URLを発行できます。');
  writeOverview(heading('グループ',canManage?'招待URLとQRコードは「招待」から確認できます。':'会話と作品案内を確認できます。'),overviewFilters('groups'),list);
}
function threadsView(){
  const {priority,status}=state.filters.threads;
  const threads=(state.detail.threads||[]).filter(item=>(!priority || Number(priority)===(item.priority || 3)) &&
    (status==='all' || status===(item.status || ''))).sort(priorityOrder);
  const list=threads.length?el('div',{class:'card-list'},...threads.map(thread=>{
    const button=el('button',{type:'button',class:'item-card','data-overview-room':thread.id,click:()=>openThread(thread)});
    button.append(tx('span',initial(thread.title),{class:'item-icon thread','aria-hidden':'true'}),
      el('span',{class:'item-copy'},tx('b',thread.title),tx('small',thread.unread?('未読 '+thread.unread+'件'):'公式個別対応')),
      el('span',{class:'item-meta'},priorityTag(thread),thread.status?tx('span',workflowLabels[thread.status]):null,
        tx('span',(thread.members??1)+'人'),thread.unread?tx('span',String(thread.unread),{class:'unread-badge'}):null));
    return button;
  })):priority || status!=='all' ? empty('条件に一致する会話はありません','重要度や対応状況を変えて検索してください。') :
    empty('公式個別対応はありません','ユーザーから公式アカウントへ届いた会話がここに表示されます。');
  writeOverview(heading('公式個別対応','運営チームで共有する公式アカウント宛ての会話です。'),overviewFilters('threads'),list);
}
let overviewPending=false;
async function refreshOverview(){
  const id=state.selected;
  if (overviewPending || document.hidden || !id || !state.detail || state.thread ||
      !['groups','threads','members'].includes(state.view)) return;
  const revision=contentRevision;
  overviewPending=true;
  try {
    const detail=await api('/accounts/'+encodeURIComponent(id));
    if (state.selected!==id || contentRevision!==revision || state.thread || $('dialog').open ||
        JSON.stringify(detail)===JSON.stringify(state.detail)) return;
    state.detail=detail;
    renderDetailCounts(detail);
    if (state.view==='groups') groupsView();
    else if (state.view==='threads') threadsView();
    else membersView();
  } catch { /* Keep the visible list until the connection is available again. */ }
  finally {overviewPending=false;}
}
function membersView(){
  const count=state.detail.account.members??0;
  $('content').replaceChildren(heading('登録人数','この運営アカウントのグループ参加者と公式個別対応の利用者を重複なく数えます。'),
    el('div',{class:'member-total'},tx('b',String(count)),tx('span','人')),
    tx('p','一般ユーザー同士のダイレクトメッセージは、登録人数の集計にも管理画面にも含まれません。',{class:'privacy-card'}));
}
function renderContent(){
  state.thread=null;
  const revision=++contentRevision;
  if(!state.detail)return;
  if(state.view==='threads')threadsView();
  else if(state.view==='members')membersView();
  else if(state.view==='profile') void renderBusinessProfile(revision);
  else if(['campaigns','menu','settings'].includes(state.view)){
    const account=state.selected;
    const path='/accounts/'+encodeURIComponent(account)+'/';
    const initialAudience=state.view==='campaigns'?campaignAudience:undefined;
    campaignAudience=undefined;
    void showBusinessConsole({view:state.view,host:$('content'),
      api:(resource,method,data)=>api(path+resource,method,data),assetRoot:apiRoot+path+'assets',
      canEdit:['owner','admin'].includes(state.detail.account.role),
      current:()=>state.selected===account && contentRevision===revision,
      openDialog,closeDialog,toast,initialAudience});
  }else groupsView();
}
async function renderBusinessProfile(revision){
  const account=state.selected;
  const path='/accounts/'+encodeURIComponent(account)+'/profile';
  const host=$('content');
  const current=()=>state.selected===account && contentRevision===revision;
  host.replaceChildren(tx('p','公開プロフィールを読み込み中…'));
  try {
    const {profile}=await api(path);
    if(!current())return;
    host.replaceChildren(businessProfileEditor(profile,{
      canEdit:['owner','admin'].includes(state.detail.account.role),
      save:async data=>(await api(path,'PATCH',data)).profile,
      onSaved:value=>{
        if(!current())return;
        state.detail.account.name=value.name;
        const listed=state.accounts.find(item=>item.id===account);
        if(listed)listed.name=value.name;
        renderDetailCounts(state.detail);
        renderAccounts();
      }
    }));
  } catch(error) {
    if(current())host.replaceChildren(tx('p',error.message,{role:'alert'}));
  }
}
function openDialog(title,...children){
  $('dialog-title').textContent=title;$('dialog-body').replaceChildren(...children);
  if(!$('dialog').open)$('dialog').showModal();$('dialog-body').querySelector('input,textarea,button')?.focus();
}
function closeDialog(){if($('dialog').open)$('dialog').close();}
function articleTarget(value){
  try{
    const target=new URL(value);
    return target.protocol==='https:'&&!target.username&&!target.password&&!target.port?target:null;
  }catch{return null;}
}
function articleDestination(item,target){
  const host=target?.hostname.replace(/^www\./,'')||'外部サイト';
  const provider=typeof item.provider==='string'?item.provider.trim():'';
  return provider && provider.toLowerCase()!==host.toLowerCase()?provider+' · '+host:host;
}
function articlesDialog(group){
  const accountId=state.selected;
  const roomId=group.id;
  const sequence=++articlesDialogSequence;
  const path='/accounts/'+encodeURIComponent(accountId)+'/groups/'+encodeURIComponent(roomId)+'/articles';
  const shell=el('section',{class:'business-articles','aria-busy':'true'});
  const isCurrent=()=>sequence===articlesDialogSequence && state.selected===accountId && $('dialog').open && shell.isConnected;
  let loading=false;
  let items=[];
  let canManage=false;
  let publishingPaused=false;
  let primaryField;
  const pendingWithdrawals=new Set();
  const withdrawalErrors=new Map();

  function restoreArticleFocus(list,target){
    if(!target)return;
    queueMicrotask(()=>{
      if(!isCurrent()||!list.isConnected)return;
      const rows=[...list.querySelectorAll('[data-article-id]')];
      const row=target.id?rows.find(candidate=>candidate.dataset.articleId===target.id):rows[target.index]||rows.at(-1);
      const control=target.id
        ? row?.querySelector('button:not(:disabled),a[href]')
        : row?.querySelector('a[href],button:not(:disabled)');
      (control||primaryField||$('dialog-close')).focus();
    });
  }
  function renderItems(list,focusTarget){
    list.replaceChildren();
    if(!items.length){
      list.append(tx('p','登録された作品案内はありません。',{class:'business-article-empty'}));
      restoreArticleFocus(list,focusTarget);
      return;
    }
    for(const item of items){
      const target=articleTarget(item.url);
      const href=target?.href;
      const copy=el('span',{class:'business-article-copy'},
        tx('b',item.title||'タイトル未設定'),tx('small','案内先 · '+articleDestination(item,target)));
      const destination=href
        ? el('a',{class:'business-article-link',href,target:'_blank',rel:'noopener noreferrer','aria-label':(item.title||'作品')+'を案内先で開く'},copy)
        : el('span',{class:'business-article-link unavailable','aria-label':'案内先URLを利用できません'},copy);
      const actionStatus=tx('span','',{class:'business-article-action-status','aria-live':'polite'});
      const itemKey=String(item.id);
      const row=el('article',{class:'business-article-row','data-article-id':itemKey},destination);
      if(canManage){
        const withdrawing=pendingWithdrawals.has(itemKey);
        actionStatus.textContent=withdrawing?'掲載を取り下げています…':withdrawalErrors.get(itemKey)||'';
        const withdraw=el('button',{type:'button',class:'secondary-button business-article-withdraw',
          'aria-label':(item.title||'作品')+'の掲載を取り下げる',disabled:withdrawing},'掲載を取り下げる');
        withdraw.addEventListener('click',async()=>{
          if(pendingWithdrawals.has(itemKey)||!isCurrent())return;
          pendingWithdrawals.add(itemKey);
          withdrawalErrors.delete(itemKey);
          withdraw.disabled=true;
          actionStatus.textContent='掲載を取り下げています…';
          try{
            await api(path+'/'+encodeURIComponent(item.id),'PATCH',{remove:true});
            if(!isCurrent())return;
            const index=items.findIndex(candidate=>candidate.id===item.id);
            items=items.filter(candidate=>candidate.id!==item.id);
            pendingWithdrawals.delete(itemKey);
            renderItems(list,{index:Math.max(0,index)});
            toast('作品案内の掲載を取り下げました。');
          }catch(error){
            if(isCurrent()){
              pendingWithdrawals.delete(itemKey);
              withdrawalErrors.set(itemKey,error.message);
              renderItems(list,{id:itemKey});
            }
          }
        });
        row.append(el('div',{class:'business-article-action'},withdraw,actionStatus));
      }
      list.append(row);
    }
  }

  function renderLoaded(){
    shell.setAttribute('aria-busy','false');
    const list=el('div',{class:'business-article-list','aria-live':'polite'});
    const content=[
      tx('p','「'+group.title+'」の参加者へ案内する作品・有料記事のリンクを管理します。外部ページの内容は自動取得しません。',{class:'business-article-intro'}),
      list
    ];
    renderItems(list);
    if(publishingPaused){
      content.splice(1,0,tx('p','公式配信の停止中は、新しい作品を登録できません。',{class:'business-article-permission'}));
    }
    if(canManage&&!publishingPaused){
      const title=el('input',{type:'text',maxlength:'100',required:true,autocomplete:'off'});
      primaryField=title;
      const url=el('input',{type:'url',maxlength:'2000',required:true,placeholder:'https://'});
      const formError=tx('p','',{class:'error-message','aria-live':'polite',hidden:true});
      const submit=el('button',{type:'submit',class:'primary-button'},'登録する');
      const form=el('form',{class:'stack business-article-form'},
        tx('b','新しい作品を案内'),
        el('label',{},document.createTextNode('作品タイトル'),title),
        el('label',{},document.createTextNode('作品URL'),url),
        formError,
        el('div',{class:'dialog-actions'},submit));
      let saving=false;
      let registered=false;
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if(saving||!isCurrent())return;
        saving=true;
        registered=false;
        formError.hidden=true;
        busy(form,true);
        try{
          const result=await api(path,'POST',{title:title.value.trim(),url:url.value.trim()});
          if(!isCurrent())return;
          if(result?.article)items=[result.article,...items.filter(item=>item.id!==result.article.id)];
          title.value='';
          url.value='';
          renderItems(list);
          registered=true;
          toast('作品案内を登録しました。');
        }catch(error){
          if(isCurrent())fail(formError,error);
        }finally{
          saving=false;
          if(isCurrent()){
            busy(form,false);
            if(registered)title.focus();
          }
        }
      });
      content.push(form);
    }
    if(!canManage){
      content.splice(1,0,tx('p','閲覧権限で表示しています。追加・撤回はオーナーまたは管理者が行えます。',{class:'business-article-permission'}));
    }
    shell.replaceChildren(...content);
  }

  async function load(){
    if(loading||!isCurrent())return;
    loading=true;
    shell.setAttribute('aria-busy','true');
    shell.replaceChildren(tx('p','作品案内を読み込んでいます…',{class:'loading','aria-live':'polite'}));
    try{
      const result=await api(path);
      if(!isCurrent())return;
      const active=document.activeElement;
      const shouldFocus=$('dialog').contains(active)&&!active.matches('button,a,input,textarea,select');
      items=Array.isArray(result?.items)?result.items:[];
      canManage=Boolean(result?.canManage);
      publishingPaused=Boolean(result?.publishingPaused);
      renderLoaded();
      if(shouldFocus)queueMicrotask(()=>{
        if(!isCurrent())return;
        (primaryField||shell.querySelector('.business-article-link[href]')||$('dialog-close')).focus();
      });
    }catch(error){
      if(!isCurrent())return;
      shell.setAttribute('aria-busy','false');
      const retry=el('button',{type:'button',class:'secondary-button',click:()=>void load()},'再読み込み');
      shell.replaceChildren(tx('p',error.message,{class:'error-message','aria-live':'polite'}),retry);
    }finally{loading=false;}
  }

  openDialog('作品案内',shell);
  void load();
}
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
  const visibility=roomVisibilityField();
  const open=el('input',{type:'radio',name:'access',value:'open',checked:true});
  const locked=el('input',{type:'radio',name:'access',value:'password'});
  const password=el('input',{type:'password',minlength:'8',maxlength:'200',autocomplete:'new-password',disabled:true});
  const passwordField=el('label',{hidden:true},document.createTextNode('参加パスワード'),password);
  const form=el('form',{class:'stack'},el('label',{},document.createTextNode('グループ名'),title),el('label',{},document.createTextNode('説明'),description),
    el('label',{},document.createTextNode('公開範囲'),visibility),tx('span','参加方法',{class:'field'}),el('div',{class:'choice-row'},
      el('label',{class:'choice'},open,el('span',{},tx('b','誰でも参加'),tx('small','招待URLを開いたユーザーが参加できます。'))),
      el('label',{class:'choice'},locked,el('span',{},tx('b','パスワード付き'),tx('small','URLとパスワードの両方が必要です。')))),passwordField);
  const sync=()=>{password.disabled=!locked.checked;password.required=locked.checked;passwordField.hidden=!locked.checked;};
  open.addEventListener('change',sync);locked.addEventListener('change',sync);
  form.addEventListener('submit',async event=>{
    event.preventDefault();busy(form,true);
    try{await api('/accounts/'+encodeURIComponent(accountId)+'/groups','POST',{title:title.value.trim(),description:description.value.trim(),visibility:visibility.value,password:locked.checked?password.value:''});closeDialog();if(state.selected===accountId)await selectAccount(accountId,false);toast('グループを作成しました。');}
    catch(error){toast(error.message);busy(form,false);}
  });
  form.append(el('div',{class:'dialog-actions'},el('button',{type:'button',class:'secondary-button',click:closeDialog},document.createTextNode('キャンセル')),el('button',{type:'submit',class:'primary-button'},document.createTextNode('作成'))));
  openDialog('グループを作成',form);
}
async function inviteDialog(group){
  const accountId=state.selected;
  const loading=tx('p','招待URLを準備しています…',{class:'loading'});
  openDialog(group.title,loading);
  try{
    const path='/accounts/'+encodeURIComponent(accountId)+'/groups/'+encodeURIComponent(group.id);
    const invite=await api(path+'/invite','POST',{});
    if(state.selected!==accountId || !loading.isConnected || !$('dialog').open)return;
    showInvite(group,path,invite);
  }catch(error){if(loading.isConnected) $('dialog-body').replaceChildren(tx('p',error.message,{class:'error-message'}));}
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
      const visibility=roomVisibilityField(invite.visibility==='public'?'public':'invite');
      const saveVisibility=el('button',{type:'button',class:'secondary-button',click:async()=>{
        saveVisibility.disabled=true;
        try{
          const next=await api(path+'/access','PATCH',{visibility:visibility.value});
          if(saveVisibility.isConnected && $('dialog').open) showInvite(group,path,next);
          toast('公開範囲を保存しました。');
        }catch(error){toast(error.message);}
        finally{saveVisibility.disabled=false;}
      }},'公開範囲を保存');
      const controls=el('div',{class:'stack'},el('label',{},document.createTextNode('公開範囲'),visibility),
        saveVisibility,tx('span','参加方法の管理',{class:'field'}));
      if(!invite.locked)controls.append(el('label',{},document.createTextNode('新しい参加パスワード'),password));
      controls.append(el('div',{class:'dialog-actions'},change,rotate));
      change.addEventListener('click',async()=>{
        if(!invite.locked&&password.value.length<8){toast('パスワードは8文字以上で入力してください。');password.focus();return;}
        change.disabled=true;
        try{const next=await api(path+'/access','PATCH',{access:invite.locked?'open':'password',password:invite.locked?'':password.value});group.locked=next.locked;if(change.isConnected && $('dialog').open) showInvite(group,path,next);toast('参加方法を変更しました。');}
        catch(error){toast(error.message);change.disabled=false;}
      });
      rotate.addEventListener('click',async()=>{
        rotate.disabled=true;
        try{const next=await api(path+'/access','PATCH',{access:invite.locked?'password':'open',rotate:true});if(rotate.isConnected && $('dialog').open) showInvite(group,path,next);toast('招待URLを再発行しました。');}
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
async function openThread(thread,kind='thread',initialQuote=null){
  const account=state.selected;
  const path='/accounts/'+encodeURIComponent(account)+'/conversations/'+encodeURIComponent(thread.id);
  const draftKey=account+':'+thread.id;
  const active={};
  state.thread=active;
  const isCurrent=()=>state.thread===active;
  const messages=el('div',{class:'message-list'});
  const time=new Intl.DateTimeFormat('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  let rows=[];
  let revision=0;
  let quote=initialQuote;
  let reply;
  let showingHistory=false;
  let mode='chat';
  let renderedMode='chat';
  let attachmentsEnabled=false;
  let attachmentMaxBytes=20_000_000;
  let uploading=false;
  const latest=el('button',{type:'button',class:'secondary-button',hidden:true},'最新の会話に戻る');

  const attachmentUrl=id=>apiRoot+path+'/attachments/'+encodeURIComponent(id);
  async function uploadFile(file){
    const type=canonicalAttachmentType(file.name,file.type);
    if(!type)throw new Error(attachmentFormatMessage);
    const previewPromise=generateAttachmentPreview(file,type);
    const response=await fetch(apiRoot+path+'/uploads',{
      method:'POST',credentials:'same-origin',headers:{Accept:'application/json','Content-Type':type,'X-File-Name':encodeURIComponent(file.name)},body:file
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'ファイルをアップロードできませんでした。');
    const preview=await previewPromise;
    if(preview&&await storeAttachmentPreview(attachmentUrl(data.id),preview))data.preview=true;
    return data;
  }
  function attachmentCards(items=[]){
    const host=el('div',{class:'business-message-attachments'});
    for(const item of items){
      const source=attachmentUrl(item.id);
      const image=item.type?.startsWith('image/');
      if(item.type?.startsWith('video/')||image){
        host.append(attachmentMediaCard(item,source,{variant:'business',meta:formatBytes(item.size)}));
        continue;
      }
      const link=el('a',{class:'business-message-attachment '+(image?'photo':'document'),href:source,target:'_blank',rel:'noopener noreferrer'});
      link.append(tx('span','FILE',{class:'business-file-icon','aria-hidden':'true'}),el('span',{},tx('b',item.name||'添付ファイル'),tx('small',formatBytes(item.size))));
      host.append(link);
    }
    return host;
  }

  function consult(row){
    if(mode!=='chat' || !isCurrent()) return;
    const explanation=tx('p',row.name+'の投稿を引用して、公式個別チャットへ移動します。');
    const excerpt=tx('blockquote',(row.body||row.attachments?.[0]?.name||'添付ファイル').slice(0,240),{class:'private-quote'});
    const submit=el('button',{type:'button',class:'primary-button',click:async()=>{
      submit.disabled=true;
      try{
        const data=await api(path+'/consult','POST',{message:row.id});
        if(!isCurrent()) return;
        const known=state.detail.threads.find(item=>item.id===data.room);
        const destination=known || {id:data.room,title:data.title || row.name,priority:3};
        if(!known) state.detail.threads.push(destination);
        closeDialog();
        await openThread(destination,'thread',data.quote);
      }catch(error){if(isCurrent())toast(error.message);}
      finally{submit.disabled=false;}
    }},'個別チャットへ');
    openDialog('非公開で個別相談',explanation,excerpt,el('div',{class:'dialog-actions'},submit));
  }

  function renderCard(row){
    const canConsult=kind==='group' && !row.official && mode==='chat';
    const sticker=findSticker(row.stickerId);
    const source=row.reply ? el('button',{type:'button',class:'private-quote business-reply-source',disabled:!row.reply_body,
      'aria-label':row.reply_body ? row.reply_name+'さんの返信元へ移動' : '返信元は表示できません',
      click:()=>showMessage(row.reply)},tx('b',row.reply_name || '返信元'),tx('span',row.reply_body || '削除されました')):null;
    const actions=mode==='chat' ? el('div',{class:'business-message-actions'},
      el('button',{type:'button',class:'secondary-button',click:()=>{
        if(sending || !isCurrent() || mode!=='chat')return;
        reply=row;
        reflectQuote();
        body.focus();
      }},'引用して返信'),
      canConsult?el('button',{type:'button',class:'secondary-button',click:()=>consult(row)},'非公開で個別相談'):null):null;
    const card=el('article',{class:'message'+(row.official?' official':''),id:'business-mid-'+row.id,tabindex:'-1'},
      tx('div',row.name+' · '+time.format(row.at),{class:'message-meta'}),
      source,row.quote ? el('blockquote',{class:'private-quote'},tx('b',row.quote.name || 'グループからの引用'),tx('span',row.quote.body)) : null,
      sticker ? stickerArt(sticker) : row.body ? tx('p',row.body) : null,
      row.attachments?.length ? attachmentCards(row.attachments) : null,
      row.receipt?.count?tx('small','既読 '+row.receipt.count+'人',{class:'business-receipt',
        title:row.receipt.people?.map(person=>person.name).join('、') || ''}):null,
      actions);
    if(canConsult){
      let hold,point;
      const interactive=target=>target.closest('button,a,video,audio,input,select,textarea');
      card.addEventListener('contextmenu',event=>{
        if(interactive(event.target))return;
        event.preventDefault();consult(row);
      });
      card.addEventListener('pointerdown',event=>{
        if(event.pointerType==='mouse'||interactive(event.target))return;
        point=[event.clientX,event.clientY];hold=setTimeout(()=>consult(row),520);
      });
      card.addEventListener('pointermove',event=>{
        if(point&&Math.hypot(event.clientX-point[0],event.clientY-point[1])>8)clearTimeout(hold);
      });
      for(const event of ['pointerup','pointercancel','pointerleave'])card.addEventListener(event,()=>clearTimeout(hold));
    }
    return card;
  }
  function renderRows(next){
    const atBottom=messages.scrollHeight-messages.scrollTop-messages.clientHeight<48;
    const previous=new Map(rows.map(row=>[row.id,JSON.stringify(row)]));
    const existing=new Map([...messages.querySelectorAll(':scope > article[id^="business-mid-"]')]
      .map(card=>[Number(card.id.slice('business-mid-'.length)),card]));
    const canReuse=renderedMode===mode;
    rows=next;
    if(!rows.length){
      messages.replaceChildren(empty('メッセージはありません','新しいメッセージをお待ちください。'));
    }else{
      const cards=rows.map(row=>{
        const current=existing.get(row.id);
        if(canReuse&&previous.get(row.id)===JSON.stringify(row)&&current)return current;
        const replacement=renderCard(row);
        if(current?.isConnected)current.replaceWith(replacement);
        return replacement;
      });
      for(const [index,card] of cards.entries()){
        const current=messages.children[index];
        if(current!==card)messages.insertBefore(card,current||null);
      }
      while(messages.children.length>cards.length)messages.lastElementChild.remove();
    }
    renderedMode=mode;
    if(atBottom)messages.scrollTop=messages.scrollHeight;
  }
  function schedule(){
    if(!isCurrent())return;
    setTimeout(async()=>{
      if(!isCurrent())return;
      try{
        if(!document.hidden && !showingHistory){
          const before=revision;
          const next=await api(path);
          if(isCurrent() && before===revision){
            const changed=mode!==(next.closed?'closed':next.mode);
            reflectConversation(next);
            if(changed || JSON.stringify(next.rows)!==JSON.stringify(rows)) renderRows(next.rows);
          }
        }
      }catch{
        // Keep the loaded history and the current draft during a temporary failure.
      }finally{schedule();}
    },4500);
  }
  const body=el('textarea',{maxlength:'4000','aria-label':'返信メッセージ'});
  const fileInput=el('input',{type:'file',multiple:true,accept:attachmentAccept,hidden:true,'aria-label':'添付ファイルを選択'});
  const uploadPreview=el('div',{class:'business-upload-preview',hidden:true,'aria-live':'polite'});
  const attachmentNote=tx('p','',{class:'business-attachment-note','aria-live':'polite'});
  const stickers=el('button',{type:'button',class:'secondary-button towa-sticker-open','aria-label':'スタンプを開く',
    'aria-haspopup':'dialog',title:'スタンプ',click:openStickers},reactionArt(findReaction('towa-wave')));
  const attach=el('button',{type:'button',class:'secondary-button business-attach',click:()=>fileInput.click()},'添付');
  const emojiButton=el('button',{type:'button',class:'secondary-button','aria-label':'絵文字を挿入','aria-haspopup':'dialog',click:()=>{
    const start=body.selectionStart;
    const end=body.selectionEnd;
    openDialog('絵文字を挿入',emojiPicker({onSelect:emoji=>{
      if (!isCurrent() || sending || mode!=='chat') { closeDialog(); return; }
      if (!insertEmoji(body,emoji,start,end)) { toast('メッセージは4000文字以内で入力してください。'); return; }
      closeDialog();
      body.focus();
    }}));
  }},'絵文字');
  const send=el('button',{type:'submit',class:'primary-button'},'送信');
  const form=el('form',{class:'reply-form'},el('div',{class:'business-compose-fields'},uploadPreview,body,attachmentNote),
    el('div',{class:'business-reply-actions'},attach,emojiButton,stickers,send),fileInput);
  const quoted=el('div',{'aria-live':'polite'});
  const note=tx('p','配信専用モードです。メッセージは「配信」から送信できます。',{class:'business-feed-note'});
  function renderUploads(message=''){
    const uploads=state.uploads.get(draftKey)||[];
    uploadPreview.hidden=!uploads.length;
    uploadPreview.replaceChildren(...uploads.map(item=>el('span',{class:'business-upload-chip'},
      tx('span',item.name),el('button',{type:'button',disabled:uploading||sending,'aria-label':item.name+'を取り消す',click:()=>{
        if(uploading||sending)return;
        state.uploads.set(draftKey,uploads.filter(upload=>upload.id!==item.id));
        renderUploads();
        body.focus();
      }},'×'))));
    attachmentNote.textContent=message || (uploads.length?'送信すると添付ファイルも共有されます。':
      attachmentsEnabled?'画像・動画・文書を3件まで添付できます。':'添付の接続準備中です。');
    attach.disabled=!attachmentsEnabled||uploading||sending||mode!=='chat'||uploads.length>=3;
    attach.title=attachmentsEnabled?'画像・動画・文書を添付':'添付の接続準備中です';
    stickers.disabled=uploading||sending||uploads.length>0||mode!=='chat';
    emojiButton.disabled=uploading||sending||mode!=='chat';
    send.disabled=uploading||sending||mode!=='chat'||(!body.value.trim()&&!uploads.length);
  }
  function reflectMode(next){
    mode=next || 'chat';
    form.hidden=mode!=='chat';
    note.textContent=mode==='closed'?'このグループは解散済みです。履歴は閲覧できます。':'配信専用モードです。メッセージは「配信」から送信できます。';
    quoted.hidden=form.hidden;
    note.hidden=!form.hidden;
    for (const control of [reserve,...groupTools]) if (control) control.hidden=mode==='closed';
    renderUploads();
  }
  function reflectConversation(data){
    attachmentsEnabled=Boolean(data.attachmentsEnabled);
    if(Number.isFinite(data.attachmentMaxBytes)&&data.attachmentMaxBytes>0)attachmentMaxBytes=data.attachmentMaxBytes;
    reflectMode(data.closed?'closed':data.mode);
  }
  function reflectQuote(){
    const references=[];
    if(reply) references.push(el('div',{class:'private-quote'},
      tx('b',reply.name+' さんに返信'),tx('span',(reply.body || reply.attachments?.[0]?.name || '添付ファイル').slice(0,120)),
      el('button',{type:'button',class:'secondary-button',click:()=>{
        if(sending)return;
        reply=null;reflectQuote();body.focus();
      }},'返信を取り消す')));
    if(quote) references.push(el('div',{class:'private-quote'},tx('b','グループからの引用 · '+quote.name),tx('span',quote.body),
      el('button',{type:'button',class:'secondary-button',click:()=>{
        if(sending)return;
        quote=null;reflectQuote();body.focus();
      }},'引用を外す')));
    quoted.replaceChildren(...references);
  }
  async function showMessage(id) {
    const current=++revision;
    try{
      if(!rows.some(row=>row.id===id)){
        const next=await api(path+'?around='+id);
        if(!isCurrent() || revision!==current)return;
        showingHistory=true;
        reflectConversation(next);
        renderRows(next.rows);
        latest.hidden=false;
      }
      closeDialog();
      const target=$('business-mid-'+id);
      target?.classList.add('highlighted');
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:'center'});
    }catch(error){if(isCurrent())toast(error.message);}
  }
  function search(){
    const query=el('input',{type:'search','aria-label':'会話内の検索キーワード',maxlength:120,required:true});
    const result=el('div',{class:'business-thread-search','aria-live':'polite'});
    const form=el('form',{class:'stack'},query,el('button',{type:'submit',class:'primary-button'},'検索'));
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const term=query.value.trim();
      if(!term) return;
      busy(form,true);
      try{
        const matches=await api(path+'/search?'+new URLSearchParams({q:term}));
        if(!isCurrent()) return;
        result.replaceChildren(...matches.map(row=>el('button',{type:'button',class:'secondary-button',click:()=>showMessage(row.id)},
          row.name+' · '+time.format(row.at)+' · '+(row.body||row.attachments?.[0]?.name||'添付ファイル').slice(0,160))));
        if(!matches.length) result.append(tx('p','一致するメッセージはありません。'));
      }catch(error){if(isCurrent())result.replaceChildren(tx('p',error.message,{class:'error-message'}));}
      finally{busy(form,false);}
    });
    openDialog('この会話のメッセージを検索',form,result);
  }
  latest.onclick=async()=>{
    latest.disabled=true;
    try{
      const data=await api(path);
      if(!isCurrent()) return;
      revision++;
      showingHistory=false;
      latest.hidden=true;
      reflectConversation(data);
      renderRows(data.rows);
      messages.scrollTop=messages.scrollHeight;
    }catch(error){if(isCurrent())toast(error.message);}
    finally{latest.disabled=false;}
  };
  let sending=false;
  async function postReply(value) {
    if (!isCurrent() || mode!=='chat' || sending) throw new Error('会話を開き直してから送信してください。');
    const payload={...value,reply:reply?.id,quote:quote?{room:quote.room,mid:quote.mid}:undefined};
    let generatedRequest=false;
    if(!payload.request){
      const fingerprint=JSON.stringify(payload);
      let pending=state.pendingSends.get(draftKey);
      if(!pending||pending.fingerprint!==fingerprint){
        pending={fingerprint,request:crypto.randomUUID()};
        state.pendingSends.set(draftKey,pending);
      }
      payload.request=pending.request;
      generatedRequest=true;
    }
    sending=true;
    busy(form,true);
    renderUploads();
    try{
      const {message}=await api(path,'POST',payload);
      if(!isCurrent())return false;
      if(generatedRequest)state.pendingSends.delete(draftKey);
      revision++;
      if(!showingHistory && !rows.some(row=>row.id===message.id))renderRows([...rows,message]);
      messages.scrollTop=messages.scrollHeight;
      quote=null;
      reply=null;
      reflectQuote();
      return true;
    }finally{
      sending=false;
      busy(form,false);
      renderUploads();
    }
  }
  let pendingSticker;
  function openStickers() {
    if((state.uploads.get(draftKey)||[]).length) return;
    openDialog('スタンプ',stickerPicker({preferences:{
      load:()=>api('/sticker-preferences'),
      favorite:(id,favorite)=>api('/sticker-preferences','PATCH',{id,favorite})
    },onSend:async(stickerId,picker)=>{
      const quoteId=quote ? quote.room+':'+quote.mid : null;
      const replyId=reply?.id;
      if (pendingSticker?.stickerId!==stickerId || pendingSticker.quoteId!==quoteId || pendingSticker.replyId!==replyId) {
        pendingSticker={stickerId,quoteId,replyId,request:crypto.randomUUID()};
      }
      const {request}=pendingSticker;
      if(!await postReply({stickerId,request}))return;
      pendingSticker=null;
      if (picker.isConnected) closeDialog();
    }}));
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const uploads=state.uploads.get(draftKey)||[];
    if(!body.value.trim()&&!uploads.length)return;
    try {
      if(!await postReply({body:body.value.trim(),attachments:uploads.map(item=>item.id)}))return;
      body.value='';
      const sentIds=uploads.map(item=>item.id).join(',');
      const currentIds=(state.uploads.get(draftKey)||[]).map(item=>item.id).join(',');
      if(sentIds===currentIds)state.uploads.delete(draftKey);
      renderUploads();
    } catch(error) {
      if(isCurrent())toast(error.message);
    } finally {
      if(isCurrent()&&!body.value&&!form.hidden)body.focus();
    }
  });
  body.addEventListener('input',()=>renderUploads());
  fileInput.addEventListener('change',async()=>{
    const selected=[...fileInput.files];
    fileInput.value='';
    if(!selected.length||!attachmentsEnabled||uploading||mode!=='chat')return;
    const existing=[...(state.uploads.get(draftKey)||[])];
    if(existing.length>=3){toast('添付ファイルは3件までです。');return;}
    const available=3-existing.length;
    const queue=selected.slice(0,available);
    if(selected.length>available)toast('添付ファイルは3件までです。');
    uploading=true;
    renderUploads('ファイルをアップロードしています…');
    try{
      for(const file of queue){
        if(file.size>attachmentMaxBytes){toast(file.name+' は '+formatBytes(attachmentMaxBytes)+' までです。');continue;}
        if(!canonicalAttachmentType(file.name,file.type)){toast(attachmentFormatMessage);continue;}
        const uploaded=await uploadFile(file);
        if(!isCurrent()||mode!=='chat')return;
        existing.push(uploaded);
        state.uploads.set(draftKey,[...existing]);
        renderUploads('アップロードしました。');
      }
    }catch(error){if(isCurrent())toast(error.message);}
    finally{
      uploading=false;
      if(isCurrent())renderUploads();
    }
  });
  const priority=el('select',{'aria-label':'会話の重要度'},...priorities.map(value=>tx('option',value===5?'5 · 最優先':value===1?'1 · 低':String(value),{value})));
  const status=el('select',{'aria-label':'利用者の対応状況'},...Object.entries(workflowLabels).map(([value,label])=>tx('option',label,{value})));
  priority.value=thread.priority || 3;
  status.value=thread.status || '';
  const workflow=el('form',{class:'business-workflow-strip'},el('label',{},'重要度 ',priority),
    kind==='thread'?el('label',{},'対応状況 ',status):null,el('button',{type:'submit',class:'secondary-button'},'会話設定を保存'));
  workflow.addEventListener('submit',async event=>{
    event.preventDefault();
    const value={priority:Number(priority.value),status:status.value};
    busy(workflow,true);
    try{
      const updated=await api(path+'/workflow','PATCH',value);
      if(!isCurrent()) return;
      Object.assign(thread,updated);
      toast('会話設定を保存しました。');
    }catch(error){if(isCurrent())toast(error.message);}
    finally{busy(workflow,false);}
  });
  const canDeliver=['owner','admin'].includes(state.detail.account.role);
  const groupPath='/accounts/'+encodeURIComponent(account)+'/groups/'+encodeURIComponent(thread.id);
  const appearanceButton=el('button',{type:'button',class:'secondary-button',click:async()=>{
    try{
      const values=await api(groupPath+'/appearance');
      if(!isCurrent())return;
      openDialog('グループの標準の見た目',appearanceForm({scope:'shared',values,business:true,onSave:changes=>api(groupPath+'/appearance','PATCH',changes)}));
    }catch(error){if(isCurrent())toast(error.message);}
  }},'標準の見た目');
  const closeButton=el('button',{type:'button',class:'secondary-button',click:()=>{
    const form=closeGroupForm(thread.title,async confirmation=>{
      await api(groupPath+'/close','POST',{confirmation});
      if(!isCurrent())return;
      thread.closed=true;
      reflectMode('closed');
      renderRows(rows);
      if(form.isConnected) closeDialog();
      toast('グループを解散しました。');
    });
    openDialog('グループを解散',form);
  }},'解散する');
  const reserve=canDeliver ? el('button',{type:'button',class:'secondary-button',click:()=>{
    campaignAudience={kind:kind==='group'?'group':'direct',room:thread.id,body:body.value};
    setView('campaigns');
  }},'配信を予約') : null;
  const groupTools=canDeliver && kind==='group' ? [appearanceButton,closeButton] : [];
  const head=el('header',{class:'conversation-head'},el('button',{type:'button','aria-label':'一覧へ戻る',click:renderContent},'←'),
    el('div',{},tx('b',thread.title),tx('small',kind==='group'?'グループチャット':'公式個別対応')),
    el('div',{class:'business-conversation-tools'},el('button',{type:'button',class:'secondary-button',click:search},'会話内を検索'),reserve,...groupTools));
  $('content').replaceChildren(tx('p','会話を読み込んでいます…',{class:'loading'}));
  try{
    const data=await api(path);
    if(!isCurrent())return;
    reflectConversation(data);
    reflectQuote();
    renderRows(data.rows);
    $('content').replaceChildren(el('section',{class:'conversation-view'},el('div',{},head,workflow,latest),messages,
      el('div',{},quoted,form,note)));
    messages.scrollTop=messages.scrollHeight;
    if (!form.hidden) body.focus();
    schedule();
  }catch(error){if(isCurrent())$('content').replaceChildren(tx('p',error.message,{class:'error-message'}));}
}
async function start(){
  state.session=await api('/session');
  if(!state.session.me){renderAuth();await verifyInviteFromHash();return;}
  if(new URLSearchParams(location.hash.slice(1)).has('invite'))clearInviteFragment();
  $('auth').hidden=true;$('console').hidden=false;$('operator-email').textContent=state.session.demo?'admin':state.session.me.email;await loadAccounts();
  setInterval(()=>void refreshOverview(),4500);
}
$('auth-form').addEventListener('submit',authSubmit);
const loginIdentity=$('auth-email');
loginIdentity.addEventListener('input',()=>loginIdentity.setCustomValidity(''));
loginIdentity.addEventListener('invalid',()=>{
  if(!state.session?.demo&&loginIdentity.value.trim()==='admin'){
    loginIdentity.setCustomValidity('admin で試す場合は「テスト用ログインはこちら」を開いてください。');
  }
});
$('register-form').addEventListener('submit',registerSubmit);
$('invite-cancel').addEventListener('click',showLogin);
$('logout').addEventListener('click',async()=>{await api('/logout','POST',{});location.replace(demo?'/demo/manage':'/manage');});
$('new-account').addEventListener('click',accountDialog);
$('new-group').addEventListener('click',groupDialog);
$('invite-operator').addEventListener('click',operatorInvite);
$('dialog-close').addEventListener('click',closeDialog);
$('dialog').addEventListener('click',event=>{if(event.target===$('dialog'))closeDialog();});
$('mobile-menu').addEventListener('click',()=>setAccountMenu(!$('console').classList.contains('menu-open')));
function dismissAccountMenu(){ setAccountMenu(false);$('mobile-menu').focus(); }
$('account-drawer-scrim').addEventListener('click',dismissAccountMenu);
compactRail.addEventListener('change',()=>setAccountMenu(false));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!$('dialog').open&&$('console').classList.contains('menu-open')) dismissAccountMenu();
});
setAccountMenu(false);
for(const tab of $('section-tabs').querySelectorAll('button'))tab.addEventListener('click',()=>setView(tab.dataset.view));
addEventListener('hashchange',()=>{
  if(!state.session?.me){void verifyInviteFromHash();return;}
  const next=route();if(next.account&&next.account!==state.selected)void selectAccount(next.account,false);else if(next.view!==state.view)setView(next.view,false);
});
document.querySelectorAll('a[href="/"]').forEach(link=>link.href=home);
start().catch(error=>{$('auth').hidden=false;fail($('auth-error'),error);});
