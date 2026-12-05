import { e } from './ui.js';
import { businessCard, richMenuLayout } from './business-ui.js';
import { menuAreaLabel, menuLayoutForCount, menuLayouts } from './menu-layouts.js';

const audienceNames = {group:'グループ',direct:'公式個別チャット','all-direct':'公式個別チャット全員'};
const scheduleStates = {draft:'下書き',scheduled:'予約済み',sent:'配信済み',failed:'配信エラー'};
const scheduleFailures = {
  audience_changed:'グループの参加者が変わりました。配信先をもう一度確認してください。',
  no_recipients:'配信を受け取れる利用者がいません。',
  business_paused:'このアカウントの配信は停止中です。',
  group_closed:'配信先のグループは解散済みです。',
  campaign_changed:'配信内容が変わりました。内容を確認してください。',
  account_missing:'Businessアカウントを確認してください。',
  scheduler_unavailable:'予約時刻の処理を開始できませんでした。',
  restricted_content:'送信できない表現が含まれています。配信内容を修正してください。'
};
const timestamp = new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tokyo'});
const jstOffset=9*60*60*1000;
const jstInput=value=>value ? new Date(value+jstOffset).toISOString().slice(0,16) : '';
const dateField=value=>input({type:'datetime-local',value:jstInput(value)});
const jstValue=field=>field.value ? Date.parse(field.value+'+09:00') : null;
const field = (label,control) => {
  if (control.tagName==='SELECT' && !control.hasAttribute('aria-label')) control.setAttribute('aria-label',label);
  return e('label',{},label,control);
};
const action = (text, click, className='secondary-button') => e('button',{type:'button',class:className,click},text);
const input = attrs => e('input',attrs);
const issue = () => e('p',{class:'error-message',role:'alert',hidden:true});
function failure(host,error) {
  host.textContent=error.message;
  host.hidden=false;
}

async function uploadImage(assetRoot,file) {
  if (file.size>2_000_000) throw new Error('画像は2MB以内で選んでください。');
  const response=await fetch(assetRoot,{method:'POST',headers:{'Content-Type':file.type},body:file});
  const result=await response.json().catch(()=>({}));
  if (!response.ok || !result.id) throw new Error(result.error || '画像を保存できませんでした。');
  return result.id;
}

export async function showBusinessConsole(context) {
  const {view,host,api,current} = context;
  const pages = {campaigns:['配信',campaignsEditor],menu:['リッチメニュー',menuEditor],settings:['応答設定',settingsEditor]};
  const [title,editor]=pages[view];
  const header = e('header',{class:'content-head'},e('h3',{},title));
  const loading = e('p',{class:'loading'},'読み込んでいます…');
  host.replaceChildren(header,loading);
  try {
    const data = view==='settings' ? await Promise.all([api(view),api('read-settings'),api('workflow')])
      .then(([response,reads,workflow])=>({...response,...reads,...workflow})) : await api(view);
    if (!current()) return;
    loading.replaceWith(editor(context,data));
  } catch (error) {
    if (current()) loading.replaceWith(e('p',{class:'error-message',role:'alert'},error.message));
  }
}

function campaignsEditor(context,data) {
  const {api,assetRoot,canEdit,current,openDialog,closeDialog,toast,initialAudience} = context;
  const {campaigns,audiences,imageEnabled} = data;
  let selected = null;
  let image = '';
  let uploading = false;
  let working = false;
  const errorHost=issue();
  const body=e('textarea',{rows:5,maxlength:4000,placeholder:'配信するお知らせを入力'});
  const label=input({type:'text',maxlength:80,placeholder:'例　開催情報を見る'});
  const url=input({type:'url',maxlength:2048,placeholder:'https://'});
  const alt=input({type:'text',maxlength:160,placeholder:'画像の内容を短く説明'});
  const file=input({type:'file',accept:'image/png,image/jpeg,image/webp',disabled:!imageEnabled});
  const uploadStatus=e('small',{role:'status'},imageEnabled?'PNG・JPEG・WebP、2MBまで':'画像ストレージに接続できません');
  const type=e('select',{'aria-label':'配信先の種類'},...Object.entries(audienceNames).map(([value,name])=>e('option',{value},name)));
  const destination=e('select',{'aria-label':'対象の会話'},e('option',{value:''},'配信先を選択'));
  const destinationLabel=field('対象の会話',destination);
  const audienceStatus=e('small',{role:'status'});
  const timing=e('select',{},e('option',{value:'now'},'今すぐ配信'),e('option',{value:'schedule'},'日時を指定して予約'));
  const scheduled=dateField(Date.now()+5*60_000);
  const scheduledLabel=field('予約配信日時（日本時間）',scheduled);
  const updateTiming=()=>{
    scheduledLabel.hidden=scheduled.disabled=timing.value!=='schedule';
    scheduled.required=!scheduled.disabled;
  };
  timing.addEventListener('change',updateTiming);
  updateTiming();
  const preview=e('div',{class:'business-visual'});
  const removeImage=action('画像を外す',()=>{image='';file.value='';uploadStatus.textContent='画像を外しました';drawPreview();});
  removeImage.hidden=true;
  const fields=e('fieldset',{class:'business-editor-fields',disabled:!canEdit},
    field('メッセージ',body),
    e('fieldset',{class:'business-link-fields'},e('legend',{},'リンクと画像'),
      field('リンク先URL',url),field('リンクテキスト',label),
      field('配信画像',file),e('div',{class:'business-media-status'},uploadStatus,removeImage),field('画像の説明',alt)),
    e('fieldset',{class:'business-target-fields'},e('legend',{},'配信先'),
      field('配信先の種類',type),destinationLabel,audienceStatus),
    field('配信タイミング',timing),scheduledLabel);
  const history = e('div',{class:'business-history'});
  const filter=e('select',{'aria-label':'履歴の状態'},
    e('option',{value:''},'すべての状態'),
    ...Object.entries(scheduleStates).map(([value,label])=>e('option',{value},label)));
  filter.addEventListener('change',()=>drawHistory());
  const readCard=()=>({url:url.value.trim(),label:label.value.trim(),image,alt:alt.value.trim()});
  const readDraft=()=>({body:body.value.trim(),card:readCard(),draftAt:timing.value==='schedule'?jstValue(scheduled):null,
    audience:{kind:type.value,room:type.value==='all-direct'?null:destination.value}});

  function drawPreview() {
    const card=businessCard(readCard(),id=>assetRoot+'/'+encodeURIComponent(id));
    removeImage.hidden=!image;
    preview.replaceChildren(e('span',{class:'business-preview-name'},'利用者側の表示'),
      body.value.trim() ? e('p',{class:'business-preview-body'},body.value.trim()) : null,
      card,body.value.trim() || card ? null : e('p',{class:'business-preview-empty'},'メッセージやリンクのプレビューがここに表示されます。'));
  }

  function updateDestinations() {
    const kind=type.value;
    const entries=kind==='group'?audiences.groups:audiences.direct;
    destinationLabel.hidden=kind==='all-direct';
    destination.required=kind!=='all-direct';
    destination.disabled=kind==='all-direct';
    destination.replaceChildren(e('option',{value:''},'配信先を選択'),
      ...entries.map(item=>e('option',{value:item.id},item.title)));
    audienceStatus.textContent=kind==='all-direct' ? '個別配信を受け取れる利用者 '+audiences.allDirectCount+'人' :
      kind==='direct' ? '対象を1人に絞って動作確認にも使えます。' : '';
  }
  type.addEventListener('change',updateDestinations);
  destination.addEventListener('change',()=>{
    const room=audiences.groups.find(item=>item.id===destination.value);
    if (type.value==='group') audienceStatus.textContent=room ? '現在の参加者 '+room.count+'人' : '';
  });

  function selectDraft(campaign, duplicate=false) {
    selected=duplicate ? null : campaign;
    body.value=campaign?.body || '';
    url.value=campaign?.card?.url || '';
    label.value=campaign?.card?.label || '';
    alt.value=campaign?.card?.alt || '';
    image=campaign?.card?.image || '';
    file.value='';
    uploadStatus.textContent=image ? '保存済みの画像' : imageEnabled?'PNG・JPEG・WebP、2MBまで':'画像ストレージに接続できません';
    type.value=campaign?.audience?.kind || (audiences.groups.length?'group':'direct');
    updateDestinations();
    destination.value=campaign?.audience?.room || '';
    if (!campaign?.audience?.room || type.value==='all-direct') destination.selectedIndex=0;
    destination.dispatchEvent(new Event('change'));
    const draftAt=duplicate ? null : campaign?.draftAt;
    timing.value=draftAt?'schedule':'now';
    scheduled.value=jstInput(draftAt || Date.now()+5*60_000);
    updateTiming();
    errorHost.hidden=true;
    drawPreview();
  }

  function drawHistory() {
    const listed=filter.value ? campaigns.filter(item=>item.status===filter.value) : campaigns;
    history.replaceChildren(...listed.map(item=>{
      const sent=item.status==='sent';
      const cancellable=['scheduled','failed'].includes(item.status);
      const last=item.scheduledAt || item.sent || item.updated;
      const openDraft=action(sent?'下書きに複製':'下書きを開く',()=>{
        if (working || uploading || !current()) return;
        selectDraft(item,sent);
        body.focus();
      });
      openDraft.disabled=working || uploading || (sent && !canEdit);
      const remove=cancellable && canEdit ? action(item.status==='failed'?'下書きに戻す':'予約を取り消す',()=>{
        if (working || !current()) return;
        const cancel=action(item.status==='failed'?'下書きに戻す':'予約を取り消す',()=>void run(async()=>{
          cancel.disabled=true;
          try {
            const result=await api('campaigns/'+item.id+'/cancel','POST',{});
            if (!current()) return;
            remember(result.campaign);
            selectDraft(result.campaign);
            closeDialog();
            toast('下書きに戻しました。');
          } catch (error) {
            if (current()) failure(confirmError,error);
          } finally {cancel.disabled=false;}
        }),'primary-button');
        const confirmError=issue();
        openDialog('配信を下書きに戻す',e('p',{},item.body || item.card?.label || '画像の配信'),
          e('p',{class:'form-note'},'内容や日時を変えて、配信先を確認し直せます。'),confirmError,
          e('div',{class:'dialog-actions'},action('戻る',closeDialog),cancel));
      }) : null;
      return e('article',{class:'business-history-row'},
        e('div',{},e('b',{},item.body || item.card?.label || '画像の配信'),
          e('small',{},audienceNames[item.audience?.kind],last?' · '+timestamp.format(last):'',
            sent?' · '+item.count+'人に配信':''),item.failure ?
            e('small',{class:'business-failure'},scheduleFailures[item.failure] || '配信内容と配信先を確認してください。') : null),
        e('div',{class:'business-history-actions'},e('span',{class:'business-sent status-'+item.status},scheduleStates[item.status]),
          cancellable ? remove : (!sent || canEdit ? openDraft : null)));
    }));
    if (!listed.length) history.append(e('p',{class:'business-preview-empty'},'該当する配信はありません。'));
  }

  function remember(campaign) {
    const index=campaigns.findIndex(item=>item.id===campaign.id);
    if (index>=0) campaigns.splice(index,1);
    campaigns.unshift(campaign);
    drawHistory();
  }

  function limitControls() {
    fields.disabled=!canEdit || working || uploading;
    saveButton.disabled=!canEdit || working || uploading;
    previewButton.disabled=saveButton.disabled;
    newButton.disabled=saveButton.disabled;
    for (const control of history.querySelectorAll('button')) control.disabled=working || uploading;
  }

  file.addEventListener('change',async()=>{
    if (!file.files.length) return;
    const selectedFile=file.files[0];
    uploadStatus.textContent='画像を保存しています…';
    errorHost.hidden=true;
    uploading=true;
    limitControls();
    try {
      const uploaded=await uploadImage(assetRoot,selectedFile);
      if (!current()) return;
      image=uploaded;
      uploadStatus.textContent='画像を追加しました';
      drawPreview();
    } catch (error) {
      if (current()) { failure(errorHost,error); uploadStatus.textContent='画像の追加に失敗しました'; }
    } finally { uploading=false;file.value='';limitControls(); }
  });

  async function saveDraft() {
    const draft=readDraft();
    if (!draft.body && !draft.card.url && !draft.card.image) throw new Error('メッセージ、リンク、画像のいずれかを入力してください。');
    if (draft.card.label && !draft.card.url) throw new Error('リンクテキストのリンク先URLを入力してください。');
    if (draft.card.url && !draft.card.url.startsWith('https://')) throw new Error('リンク先は https:// で始まるURLを入力してください。');
    const route=selected ? 'campaigns/'+selected.id : 'campaigns';
    const result=await api(route,selected?'PATCH':'POST',draft);
    if (!current()) return null;
    selected=result.campaign;
    remember(selected);
    return selected;
  }

  async function run(task) {
    if (working || uploading || !canEdit || !current()) return;
    errorHost.hidden=true;
    working=true;
    limitControls();
    try { await task(); }
    catch (error) { if (current()) failure(errorHost,error); }
    finally {working=false;limitControls();}
  }

  const saveButton=action('下書きを保存',()=>void save('draft'));
  const previewButton=action('配信前に確認',()=>void save('preview'),'primary-button');
  const newButton=action('新規作成',()=>{selectDraft(null);body.focus();});
  const form=e('form',{class:'stack business-form'},fields,errorHost,
    e('div',{class:'business-form-actions'},newButton,saveButton,previewButton));
  form.addEventListener('submit',event=>event.preventDefault());
  form.addEventListener('input',drawPreview);

  function save(mode) {
    // Native field validation must run before the form is disabled during the request.
    if (!form.reportValidity()) return;
    return run(async()=>{
      const scheduledAt=timing.value==='schedule' ? jstValue(scheduled) : null;
      if (mode==='preview' && scheduledAt!==null && (!Number.isFinite(scheduledAt) || scheduledAt<=Date.now())) {
        throw new Error('予約日時は現在より後にしてください。');
      }
      const campaign=await saveDraft();
      if (!campaign) return;
      if (mode==='draft') { toast('下書きを保存しました。'); return; }
      const target=await api('campaigns/'+campaign.id+'/preview','POST');
      if (!current()) return;
      const names=(target.rooms || []).map(room=>typeof room==='string'?room:room.title).filter(Boolean);
      const limit=names.slice(0,8);
      const confirmationError=issue();
      const publish=action(scheduledAt?'予約を確定':'配信を確定',async()=>{
        if (working || !current()) return;
        working=true;
        limitControls();
        publish.disabled=true;
        confirmationError.hidden=true;
        try {
          const result=await api('campaigns/'+campaign.id+(scheduledAt?'/schedule':'/send'),'POST',
            scheduledAt ? {token:target.token,scheduledAt} : {token:target.token});
          if (!current()) return;
          remember(result.campaign);
          selectDraft(null);
          closeDialog();
          toast(scheduledAt?'配信を予約しました。':'配信しました。');
        } catch (error) {
          if (current()) failure(confirmationError,error);
          publish.disabled=false;
        } finally {working=false;limitControls();}
      },'primary-button');
      publish.disabled=!target.count;
      openDialog('配信先の確認',
        e('p',{class:'business-confirm-count'},target.count+'人に配信'),
        scheduledAt ? e('p',{},timestamp.format(scheduledAt)+'（日本時間）に予約') : null,
        e('p',{},audienceNames[campaign.audience.kind]),
        campaign.audience.kind==='group' ? e('p',{class:'form-note'},'配信はグループに1件投稿され、あとから参加した方も履歴で閲覧できます。') : null,
        scheduledAt ? e('p',{class:'form-note'},'確認した対象を予約します。配信停止などにより、実際の配信人数は変わることがあります。') : null,
        limit.length ? e('ul',{class:'business-audience-list'},...limit.map(name=>e('li',{},name)),
          names.length>limit.length?e('li',{},'ほか '+(names.length-limit.length)+'件'):null) : null,
        e('p',{class:'business-preview-body'},campaign.body),
        businessCard(campaign.card,id=>assetRoot+'/'+encodeURIComponent(id)),confirmationError,
        e('div',{class:'dialog-actions'},action('戻る',closeDialog),publish));
    });
  }

  selectDraft(null);
  if (initialAudience) {
    body.value=initialAudience.body || '';
    type.value=initialAudience.kind;
    updateDestinations();
    destination.value=initialAudience.room;
    destination.dispatchEvent(new Event('change'));
    timing.value='schedule';
    updateTiming();
    drawPreview();
  }
  drawHistory();
  limitControls();
  const updateHistory=action('履歴を更新',async()=>{
    updateHistory.disabled=true;
    try {
      const latest=await api('campaigns');
      if (!current()) return;
      campaigns.splice(0,campaigns.length,...latest.campaigns);
      drawHistory();
    } catch (error) { if (current()) failure(errorHost,error); }
    finally {updateHistory.disabled=false;}
  });
  return e('div',{class:'business-console'},
    !canEdit ? e('p',{class:'form-note'},'配信を作成できるのはオーナーと管理者です。') : null,
    e('div',{class:'business-editor-grid'},form,preview),
    e('section',{class:'business-history-section','aria-label':'下書きと配信履歴'},e('h4',{},'下書きと配信履歴'),
      e('div',{class:'business-preview-controls'},filter,updateHistory),history));
}

function settingsEditor(context,data) {
  const {api,canEdit,current,toast}=context;
  const status=issue();
  const mode=e('select',{},e('option',{value:'chat'},'対話型チャット'),e('option',{value:'broadcast'},'配信専用'));
  mode.value=data.mode || 'chat';
  const enabled=input({type:'checkbox',checked:!!data.greetingEnabled});
  const greeting=e('textarea',{rows:5,maxlength:1000,placeholder:'初めてつながった利用者に送るメッセージ'});
  greeting.value=data.greeting || '';
  const save=e('button',{type:'submit',class:'primary-button'},'応答設定を保存');
  const fields=e('fieldset',{class:'business-editor-fields',disabled:!canEdit},
    field('会話モード',mode),e('p',{class:'form-note'},'配信専用では公式個別チャットとグループが閲覧用になり、配信は引き続き送れます。'),
    e('label',{class:'business-option'},enabled,'あいさつメッセージを送信する'),
    field('あいさつメッセージ',greeting),e('p',{class:'form-note'},'利用者が初めて公式個別チャットを開いたときに1回送ります。'),
    status,save);
  const form=e('form',{class:'stack business-form'},fields);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!canEdit || fields.disabled || !current()) return;
    status.hidden=true;
    const value={mode:mode.value,greetingEnabled:enabled.checked,greeting:greeting.value.trim()};
    fields.disabled=true;
    try {
      await api('settings','PATCH',value);
      if (current()) toast('応答設定を保存しました。');
    } catch (error) { if (current()) failure(status,error); }
    finally { fields.disabled=false; }
  });
  const readVisibility=e('select',{},
    e('option',{value:'mutual'},'利用者と運用者の双方に表示'),
    e('option',{value:'operator-only'},'運用者だけに表示'),
    e('option',{value:'off'},'表示しない'));
  readVisibility.value=data.readVisibility || 'mutual';
  const readFields=e('fieldset',{class:'business-editor-fields',disabled:!canEdit},
    e('h4',{},'既読の表示範囲'),field('既読を表示する相手',readVisibility),
    e('p',{class:'form-note'},'表示されるのは、共有に同意した利用者の既読です。'));
  const readForm=saveSetting('read-settings','既読設定を保存',readFields,()=>({readVisibility:readVisibility.value}));

  const terms=e('div',{class:'business-editor-fields'});
  const add=action('NGワードを追加',()=>addTerm());
  function addTerm(value={}) {
    const word=input({type:'text',maxlength:80,value:value.term || '',required:true});
    const scope=e('select',{},e('option',{value:'both'},'グループと個別'),e('option',{value:'group'},'グループのみ'),
      e('option',{value:'direct'},'公式個別のみ'));
    scope.value=value.scope || 'both';
    const row=e('div',{class:'business-term',},field('NGワード',word),field('適用先',scope),
      action('削除',()=>{row.remove();add.focus();}));
    terms.append(row);
    if (!value.term) word.focus();
  }
  for (const term of data.terms || []) addTerm(term);
  const termFields=e('fieldset',{class:'business-editor-fields',disabled:!canEdit},
    e('h4',{},'NGワード'),e('p',{class:'form-note'},'該当する送信や編集を止めます。配信も対象です。'),
    terms,add);
  const termForm=saveSetting('workflow','NGワード設定を保存',termFields,()=>({
    terms:[...terms.children].map(row=>({term:row.querySelector('input').value.trim(),scope:row.querySelector('select').value}))
  }));

  function saveSetting(resource,label,fieldset,read) {
    const issueHost=issue();
    fieldset.append(issueHost,e('button',{type:'submit',class:'primary-button'},label));
    const settingsForm=e('form',{class:'stack business-form'},fieldset);
    settingsForm.addEventListener('submit',async event=>{
      event.preventDefault();
      if (!canEdit || fieldset.disabled || !current()) return;
      const value=read();
      fieldset.disabled=true;
      issueHost.hidden=true;
      try {
        await api(resource,'PATCH',value);
        if (current()) toast('設定を保存しました。');
      } catch (error) { if (current()) failure(issueHost,error); }
      finally { fieldset.disabled=false; }
    });
    return settingsForm;
  }
  return e('div',{class:'business-console'},form,readForm,termForm);
}

function menuEditor(context, data) {
  const {api,assetRoot,canEdit,current,toast}=context;
  const preview=e('div',{class:'business-visual'});
  const errorHost=issue();
  const list=e('div',{class:'business-menu-editor'});
  const save=e('button',{type:'submit',class:'primary-button'},'メニューを保存');
  const title=input({type:'text',maxlength:30,value:data.title || '公式メニュー',required:true});
  const enabled=input({type:'checkbox',checked:!!data.enabled});
  const open=input({type:'checkbox',checked:!!data.openByDefault});
  const starts=dateField(data.startsAt);
  const ends=dateField(data.endsAt);
  const pattern=e('select',{},...Object.entries(menuLayouts).map(([key,config])=>e('option',{value:key},config.label)));
  pattern.value=data.layout || menuLayoutForCount(data.items?.length || 1);
  const entries=[];
  let uploads=0;
  let saving=false;
  let previewTimer;
  const imageUrl=id=>assetRoot+'/'+encodeURIComponent(id);
  const background=imageControl(data.background,'背景画像（メニュー全体）');
  const fields=e('fieldset',{class:'business-editor-fields',disabled:!canEdit},
    field('表示名',title),field('レイアウト',pattern),background.node,
    e('div',{class:'business-preview-controls'},e('label',{class:'business-option'},enabled,'メニューを公開する'),
      e('label',{class:'business-option'},open,'会話を開くときに展開する')),
    e('div',{class:'business-preview-controls'},field('公開開始（日本時間、任意）',starts),field('公開終了（日本時間、任意）',ends)),
    list,errorHost,save);
  const form=e('form',{class:'stack business-form'},fields);

  function imageControl(initial,labelText) {
    let id=initial || '';
    const file=input({type:'file',accept:'image/png,image/jpeg,image/webp,image/gif',disabled:!data.imageEnabled});
    const status=e('small',{role:'status'},id?'保存済みの画像':data.imageEnabled?'2MBまで':'画像ストレージに接続できません');
    const clear=action('画像を外す',()=>{
      id='';clear.hidden=true;status.textContent='画像を外しました';drawPreview();
    });
    clear.hidden=!id;
    file.addEventListener('change',async()=>{
      const selected=file.files[0];
      if (!selected) return;
      uploads++;
      save.disabled=true;
      file.disabled=true;
      clear.disabled=true;
      status.textContent='画像を保存しています…';
      errorHost.hidden=true;
      try {
        id=await uploadImage(assetRoot,selected);
        status.textContent='画像を追加しました';clear.hidden=false;
        if (current()) drawPreview();
      } catch (error) {
        status.textContent='画像の追加に失敗しました';
        if (current()) failure(errorHost,error);
      } finally {
        uploads--;save.disabled=uploads>0;file.disabled=false;clear.disabled=false;file.value='';
      }
    });
    return {node:e('div',{class:'business-menu-media'},field(labelText,file),e('div',{class:'business-media-status'},status,clear)),get id(){return id;}};
  }

  function area(index,value={}) {
    const name=input({type:'text',maxlength:40,value:value.label || ''});
    const target=input({type:'url',maxlength:2048,value:value.url || '',placeholder:'https://'});
    const text=e('textarea',{rows:2,maxlength:500});
    text.value=value.text || '';
    const actionType=e('select',{},e('option',{value:'none'},'何もしない'),e('option',{value:'link'},'外部リンクを開く'),
      e('option',{value:'text'},'チャットの入力欄にセットする'));
    actionType.value=value.action || (value.url?'link':'none');
    const image=imageControl(value.image,'エリア画像（任意）');
    const alternative=input({type:'text',maxlength:160,value:value.alt || ''});
    const urlField=field('リンク先URL',target);
    const textField=field('入力するメッセージ',text);
    const reflectAction=()=>{
      name.required=actionType.value!=='none';
      urlField.hidden=target.disabled=actionType.value!=='link';target.required=!target.disabled;
      textField.hidden=text.disabled=actionType.value!=='text';text.required=!text.disabled;
    };
    reflectAction();
    actionType.addEventListener('change',reflectAction);
    return {node:e('fieldset',{class:'business-menu-row'},e('legend',{},menuAreaLabel(index)),field('エリア名',name),
      field('アクション',actionType),urlField,textField,image.node,field('画像の説明',alternative)),
    read:()=>({label:name.value.trim(),action:actionType.value,url:target.value.trim(),text:text.value.trim(),
      image:image.id,alt:alternative.value.trim()})};
  }

  const visible=()=>entries.slice(0,menuLayouts[pattern.value].count);
  function drawPreview() {
    const name=title.value.trim() || '公式メニュー';
    preview.replaceChildren(e('span',{class:'business-preview-name'},'利用者側の表示'),
      e('b',{},name),richMenuLayout({layout:pattern.value,background:background.id,items:visible().map(entry=>entry.read())},imageUrl,{preview:true}));
  }
  function drawAreas() {
    list.replaceChildren(...visible().map(item=>item.node));
    drawPreview();
  }
  for (let index=0;index<6;index++) entries.push(area(index,data.items?.[index]));
  drawAreas();
  pattern.addEventListener('change',drawAreas);
  form.addEventListener('input',()=>{
    clearTimeout(previewTimer);
    previewTimer=setTimeout(()=>{if(current()) drawPreview();},200);
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!canEdit || saving || uploads || !current()) return;
    const data={items:visible().map(item=>item.read()),layout:pattern.value,title:title.value.trim(),background:background.id,
      enabled:enabled.checked,openByDefault:open.checked,startsAt:jstValue(starts),endsAt:jstValue(ends)};
    saving=true;
    fields.disabled=true;
    errorHost.hidden=true;
    try {
      await api('menu','PATCH',data);
      if (current()) toast('リッチメニューを保存しました。');
    } catch (error) { if (current()) failure(errorHost,error); }
    finally { saving=false;fields.disabled=false; }
  });
  return e('div',{class:'business-console'},e('div',{class:'business-editor-grid'},form,preview));
}
