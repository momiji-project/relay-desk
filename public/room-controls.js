import { e } from './ui.js';

export function roomVisibilityField(value='invite') {
  const field=e('select',{'aria-label':'公開範囲'},
    e('option',{value:'invite'},'招待URLを受け取った人だけ'),
    e('option',{value:'public'},'公開ルームの一覧に掲載'));
  field.value=value;
  return field;
}

export function closeGroupForm(title,onClose) {
  const confirmation=e('input',{id:'close-room-confirmation',autocomplete:'off',maxlength:50,required:true});
  const feedback=e('p',{role:'alert',class:'form-error',hidden:true});
  const submit=e('button',{type:'submit',class:'button danger primary-button',disabled:true},'グループを解散');
  const form=e('form',{class:'stack'},
    e('p',{class:'form-copy'},'解散すると招待URLが失効し、新しい投稿や配信は停止します。参加者はこれまでの履歴を閲覧できます。'),
    e('label',{for:confirmation.id},'確認のため「'+title+'」と入力'),confirmation,
    feedback,e('div',{class:'form-actions'},submit));
  confirmation.oninput=()=>{submit.disabled=confirmation.value!==title;};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled || confirmation.value!==title) return;
    submit.disabled=confirmation.disabled=true;
    feedback.hidden=true;
    try { await onClose(confirmation.value); }
    catch(error){feedback.textContent=error.message;feedback.hidden=false;}
    finally{submit.disabled=confirmation.disabled=false;}
  };
  return form;
}
