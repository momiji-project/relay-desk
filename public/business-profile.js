import { avatar, e } from './ui.js';
import { findAnimal, legacyAvatarKeys, otherAvatars, zodiacAvatars } from './avatars.js';

let profileHeadingSequence=0;
const registrationDate = new Intl.DateTimeFormat('ja-JP',{year:'numeric',month:'long',day:'numeric'});

function httpsWebsite(value) {
  try {
    const url=new URL(value);
    return url.protocol==='https:' && url.hostname && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function registeredAt(value) {
  const time=Number(value);
  const date=new Date(time);
  return Number.isFinite(time) && Number.isFinite(date.getTime()) ? registrationDate.format(date) : '';
}

export function businessProfileCard(profile={}) {
  const headingId='business-profile-name-'+(++profileHeadingSequence);
  const website=httpsWebsite(profile.website);
  const created=registeredAt(profile.created);
  return e('article',{class:'business-profile-card','aria-labelledby':headingId},
    e('div',{class:'business-profile-identity'},
      avatar(profile,'large',true),
      e('div',{},e('div',{class:'business-profile-name-line'},
        e('h3',{id:headingId},profile.name || '公式アカウント'),
        e('span',{class:'business-profile-official'},'公式')),
      created ? e('p',{class:'business-profile-created'},'TowaNote 登録日　'+created) : null)),
    profile.description ? e('p',{class:'business-profile-description'},profile.description) :
      e('p',{class:'business-profile-description empty'},'紹介文はまだ登録されていません。'),
    website ? e('a',{class:'business-profile-website',href:website.href,target:'_blank',
      rel:'noopener noreferrer'},'公式サイトを開く') : null);
}

function optionFor(item,value=item.id,label=item.label) {
  return e('option',{value},label);
}

function avatarSelect(selected) {
  const choices=e('select',{name:'avatar','aria-label':'プロフィールアイコン',required:true},
    e('optgroup',{label:'十二支'},...zodiacAvatars.map(item=>optionFor(item))),
    e('optgroup',{label:'ほかの動物'},...otherAvatars.map(item=>optionFor(item))));
  if(legacyAvatarKeys.includes(selected)) {
    const animal=findAnimal(selected);
    choices.prepend(e('optgroup',{label:'現在の従来アイコン'},
      optionFor(animal || {label:'従来アイコン'},selected,'従来の'+(animal?.label || 'アイコン'))));
  }
  choices.value=selected;
  return choices;
}

function labelled(label,control,hint) {
  const id='business-profile-field-'+(++profileHeadingSequence);
  control.setAttribute('aria-labelledby',id);
  if (hint) control.setAttribute('aria-describedby',id+'-hint');
  return e('label',{class:'business-profile-field'},e('span',{id},label),control,
    hint ? e('small',{id:id+'-hint'},hint) : null);
}

export function businessProfileEditor(profile={},options={}) {
  const {canEdit=false,save,onSaved}=options;
  if(!canEdit) {
    const card=businessProfileCard(profile);
    card.classList.add('business-profile-editor-view');
    return card;
  }

  let current={...profile};
  let saving=false;
  const titleId='business-profile-editor-'+(++profileHeadingSequence);
  const preview=e('div',{class:'business-profile-preview',role:'region','aria-label':'利用者側の表示プレビュー'});
  const name=e('input',{name:'name',type:'text',maxlength:50,required:true,value:profile.name || ''});
  const avatarChoice=avatarSelect(profile.avatar);
  const description=e('textarea',{name:'description',maxlength:240,rows:5,
    placeholder:'活動内容や、利用者へ伝えたい安心情報を入力します。'},profile.description || '');
  const website=e('input',{name:'website',type:'url',inputmode:'url',maxlength:500,
    placeholder:'https://example.com',value:profile.website || ''});
  const count=e('small',{class:'business-profile-count','aria-live':'polite'});
  const error=e('p',{class:'error-message business-profile-error',role:'alert',hidden:true});
  const status=e('p',{class:'business-profile-status',role:'status','aria-live':'polite'});
  const submit=e('button',{class:'primary-button',type:'submit'},'公開プロフィールを保存');

  const draft=()=>({...current,name:name.value.trim(),avatar:avatarChoice.value,
    description:description.value.trim(),website:website.value.trim()});
  const draw=()=>{
    count.textContent=Array.from(description.value).length+' / 240文字';
    preview.replaceChildren(businessProfileCard(draft()));
  };
  for(const control of [name,avatarChoice,description,website]) {
    control.addEventListener('input',draw);
    control.addEventListener('change',draw);
  }

  const form=e('form',{class:'business-profile-form','aria-labelledby':titleId},
    labelled('公開名',name,'利用者側の会話・プロフィールに共通で表示されます。'),
    labelled('プロフィールアイコン',avatarChoice),
    labelled('紹介文',description),count,
    labelled('公式サイト',website,'公開してよい https:// のURLだけを入力してください。'),
    error,status,submit);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving || typeof save!=='function') return;
    saving=true;
    error.hidden=true;
    status.textContent='保存しています…';
    submit.disabled=true;
    try {
      const updated=await save({name:name.value.trim(),avatar:avatarChoice.value,
        description:description.value.trim(),website:website.value.trim(),revision:current.revision});
      current={...updated};
      status.textContent='公開プロフィールを保存しました。';
      draw();
      await onSaved?.(current);
    } catch (failure) {
      status.textContent='';
      error.textContent=failure?.message || '公開プロフィールを保存できませんでした。';
      error.hidden=false;
    } finally {
      saving=false;
      submit.disabled=false;
    }
  });

  draw();
  return e('section',{class:'business-profile-editor',role:'region','aria-labelledby':titleId},
    e('header',{class:'business-profile-editor-head'},e('h2',{id:titleId},'利用者に表示するプロフィール'),
      e('p',{},'公開名・アイコン・紹介文・公式サイト・TowaNote登録日が利用者に表示されます。')),
    preview,form);
}
