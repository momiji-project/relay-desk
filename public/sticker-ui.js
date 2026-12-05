import { e, button } from './ui.js';
import { findSticker, stickerCategories, stickerCharacters, stickerScenes } from './stickers.js';

function cellAttributes(cell, columns) {
  return {'data-x':cell % columns,'data-y':Math.floor(cell / columns),'aria-hidden':'true'};
}

export function reactionArt(reaction) {
  return e('span',{class:'towa-reaction-art',...cellAttributes(reaction.cell,5)});
}

export function stickerArt(sticker) {
  const {character,scene}=sticker;
  return e('img',{class:'towa-sticker',alt:character.label+'のスタンプ「'+scene.label+'」',
    src:sticker.imagePath ?? '/icons/stickers-v3/'+character.id+'/'+scene.id+'.webp',
    width:176,height:176,loading:'lazy',decoding:'async',draggable:'false'});
}

function japaneseSearch(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g,letter=>String.fromCharCode(letter.charCodeAt(0)-96)).trim();
}

export function stickerPicker({defaultCharacter,onSend}) {
  const character=e('select',{'aria-label':'キャラクター'},
    ...stickerCharacters.map(item=>e('option',{value:item.id},item.label)));
  if (stickerCharacters.some(item=>item.id===defaultCharacter)) character.value=defaultCharacter;
  const search=e('input',{type:'search',maxlength:48,placeholder:'例　おはよう、ありがとう','aria-label':'スタンプの言葉で検索'});
  const results=e('div',{class:'towa-sticker-grid','aria-label':'スタンプ一覧'});
  const information=e('p',{class:'towa-sticker-count',role:'status'});
  const preview=e('div',{class:'towa-sticker-preview'});
  const error=e('p',{class:'towa-sticker-error',role:'alert',hidden:true});
  const send=button('スタンプを送信',null,{class:'towa-sticker-send',disabled:true});
  let category='';
  let selected=null;
  let pending=false;
  const categories=[{id:'',label:'すべて'},...stickerCategories].map(item=>{
    const control=button(item.label,()=>{
      category=item.id;
      render();
    },{class:'towa-sticker-filter','aria-pressed':item.id===''?'true':'false'});
    return {id:item.id,control};
  });
  const filter=e('div',{class:'towa-sticker-filters',role:'group','aria-label':'スタンプの種類'},
    ...categories.map(item=>item.control));
  const root=e('section',{class:'towa-sticker-picker'},
    e('div',{class:'towa-sticker-controls'},e('label',{},'キャラクター',character),e('label',{},'検索',search)),
    filter,information,results,
    e('div',{class:'towa-sticker-confirm'},preview,error,send));

  function updateSelection() {
    for (const choice of results.querySelectorAll('button')) {
      choice.setAttribute('aria-pressed',String(choice.dataset.sticker===selected?.id));
    }
    preview.replaceChildren(selected
      ? stickerArt(selected)
      : e('span',{},'スタンプを選んで送信'));
    send.disabled=pending || !selected;
    error.hidden=true;
  }

  function render() {
    const term=japaneseSearch(search.value);
    const choices=stickerScenes.filter(scene=>
      (!category || scene.category===category) &&
      (!term || japaneseSearch(scene.label+' '+scene.keywords).includes(term))
    ).map(scene=>findSticker(character.value+':'+scene.id));
    if (!choices.some(choice=>choice.id===selected?.id)) selected=null;
    for (const item of categories) item.control.setAttribute('aria-pressed',String(item.id===category));
    results.replaceChildren(...choices.map(sticker=>e('button',{type:'button',class:'towa-sticker-choice',
      'data-sticker':sticker.id,'aria-label':sticker.scene.label,'aria-pressed':'false',click:()=>{
        if (pending) return;
        selected=sticker;
        updateSelection();
      }},stickerArt(sticker))));
    information.textContent=choices.length ? choices.length+'件' : '該当するスタンプがありません';
    results.scrollTop=0;
    updateSelection();
  }

  send.addEventListener('click',async()=>{
    if (!selected || pending) return;
    pending=true;
    send.disabled=true;
    const controls=[character,search,...categories.map(item=>item.control),...results.querySelectorAll('button')];
    for (const control of controls) control.disabled=true;
    error.hidden=true;
    root.setAttribute('aria-busy','true');
    try {
      await onSend(selected.id,root);
    } catch (failure) {
      error.textContent=failure.message || 'スタンプを送信できませんでした。';
      error.hidden=false;
    } finally {
      pending=false;
      send.disabled=!selected;
      for (const control of controls) control.disabled=false;
      root.removeAttribute('aria-busy');
    }
  });

  character.addEventListener('change',render);
  search.addEventListener('input',render);
  render();
  return root;
}
