import { e } from './ui.js';
import { chatThemes } from './chat-themes.js';
import { chatWallpapers } from './chat-wallpapers.js';

export function appearanceForm({scope,values={},onSave,business=false}) {
  const global=scope==='global';
  const shared=scope==='shared';
  const inherited=global?'アプリテーマに合わせる':shared?'各参加者の全体設定を使う':'この会話の標準を使う';
  const select=(id,options,initial,empty)=>{
    const field=e('select',{id},e('option',{value:''},empty),
      ...options.map(option=>e('option',{value:option.id},option.name)));
    field.value=initial || '';
    return field;
  };
  const color=select('appearance-color',chatThemes,values.color,inherited);
  const wallpaper=select('appearance-wallpaper',chatWallpapers,values.wallpaper,global?'標準の無地':inherited);
  const feedback=e('p',{role:'status',class:'form-copy'});
  const submit=e('button',{type:'submit',class:business?'primary-button':'button primary'},'見た目を保存');
  const explanation=global?'会話ごとに見た目を設定していないときの既定値です。':shared?
    'このグループの参加者に適用されます。参加者の個別設定がある場合は、その画面で個別設定が優先されます。':
    '変更は自分の画面だけに適用されます。';
  const form=e('form',{class:'stack'},e('p',{class:'form-copy'},explanation),
    e('label',{for:color.id},'メッセージ色'),color,e('label',{for:wallpaper.id},'壁紙'),wallpaper,
    feedback,e('div',{class:business?'dialog-actions':'form-actions'},submit));
  const selected=()=>({color:color.value||null,wallpaper:wallpaper.value||null});
  let baseline=selected();
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(submit.disabled) return;
    const current=selected();
    const patch=Object.fromEntries(Object.entries(current).filter(([field,value])=>baseline[field]!==value));
    if (!Object.keys(patch).length) {
      feedback.textContent='見た目の変更はありません。';
      return;
    }
    submit.disabled=color.disabled=wallpaper.disabled=true;
    feedback.textContent='';
    try{
      await onSave(patch);
      baseline=current;
      feedback.textContent='見た目を保存しました。';
    }catch(error){feedback.textContent=error.message;}
    finally{submit.disabled=color.disabled=wallpaper.disabled=false;}
  });
  return form;
}
