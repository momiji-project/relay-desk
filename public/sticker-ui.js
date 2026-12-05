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

export function stickerPicker({defaultCharacter,onSend,preferences}) {
  const character=e('select',{'aria-label':'キャラクター'},
    ...stickerCharacters.map(item=>e('option',{value:item.id},item.label)));
  if (stickerCharacters.some(item=>item.id===defaultCharacter)) character.value=defaultCharacter;
  const search=e('input',{type:'search',maxlength:48,placeholder:'例　おはよう、ありがとう','aria-label':'スタンプの言葉で検索'});
  const results=e('div',{class:'towa-sticker-grid','aria-label':'スタンプ一覧'});
  const information=e('p',{class:'towa-sticker-count',role:'status'});
  const preview=button('',closePreview,{class:'towa-sticker-preview','aria-label':'拡大したスタンプから一覧に戻る'});
  const error=e('p',{class:'towa-sticker-error',role:'alert',hidden:true});
  const send=button('スタンプを送信',null,{class:'towa-sticker-send',disabled:true});
  const close=button('',closePreview,{class:'towa-sticker-close',icon:'x','aria-label':'スタンプの確認を閉じる'});
  const favorite=button('お気に入りに追加',saveFavorite,{class:'towa-sticker-favorite',disabled:true});
  const confirmation=e('div',{class:'towa-sticker-overlay',hidden:true},
    e('section',{class:'towa-sticker-confirm','aria-label':'選んだスタンプの確認'},close,preview,error,
      e('div',{class:'towa-sticker-actions'},favorite,send)));
  let category='';
  let selected=null;
  let pending=false;
  let saving=false;
  let returningTo;
  let restorePickerHeader;
  let view='all';
  let saved;
  let failed=false;
  let refreshOnClose=false;
  const tabs=[['all','すべて'],['favorite','お気に入り'],['recent','履歴']].map(([id,label])=>{
    const control=button(label,()=>{view=id;render();},{class:'towa-sticker-tab','aria-pressed':String(id===view)});
    return {id,control};
  });
  const categories=[{id:'',label:'すべて'},...stickerCategories].map(item=>{
    const control=button(item.label,()=>{
      category=item.id;
      render();
    },{class:'towa-sticker-filter','aria-pressed':item.id===''?'true':'false'});
    return {id:item.id,control};
  });
  const filter=e('div',{class:'towa-sticker-filters',role:'group','aria-label':'スタンプの種類'},
    ...categories.map(item=>item.control));
  const characterField=e('label',{},'キャラクター',character);
  const browsing=e('div',{class:'towa-sticker-browsing'},
    e('div',{class:'towa-sticker-tabs',role:'group','aria-label':'スタンプの切り替え'},...tabs.map(tab=>tab.control)),
    e('div',{class:'towa-sticker-controls'},characterField,e('label',{},'検索',search)),filter,information,results);
  const root=e('section',{class:'towa-sticker-picker'},browsing,confirmation);

  function updateActions() {
    const marked=!!selected && saved?.favorites.includes(selected.id);
    favorite.textContent=marked?'お気に入りから外す':'お気に入りに追加';
    favorite.disabled=!saved || saving || pending;
    favorite.setAttribute('aria-pressed',String(!!marked));
    send.disabled=pending;
    close.disabled=pending;
    preview.disabled=pending;
  }

  function openPreview(sticker,tile) {
    returningTo=tile;
    selected=sticker;
    preview.replaceChildren(stickerArt(sticker));
    error.hidden=true;
    confirmation.hidden=false;
    browsing.inert=true;
    const dialog=root.closest('dialog');
    const outerClose=dialog?.querySelector(':scope > :is(.dialog-header,header) button');
    if (outerClose) {
      outerClose.inert=true;
      outerClose.setAttribute('aria-hidden','true');
      restorePickerHeader=()=>{
        outerClose.inert=false;
        outerClose.removeAttribute('aria-hidden');
        dialog.removeEventListener('close',restorePickerHeader);
      };
      dialog.addEventListener('close',restorePickerHeader,{once:true});
    }
    updateActions();
    close.focus({preventScroll:true});
  }

  function closePreview() {
    if (pending || confirmation.hidden) return;
    const id=selected?.id;
    const scroll=results.scrollTop;
    confirmation.hidden=true;
    browsing.inert=false;
    restorePickerHeader?.();
    restorePickerHeader=undefined;
    selected=null;
    if (refreshOnClose) {
      refreshOnClose=false;
      render();
      results.scrollTop=scroll;
    }
    const tile=returningTo?.isConnected ? returningTo : [...results.querySelectorAll('button')].find(item=>item.dataset.sticker===id);
    (tile || tabs.find(tab=>tab.id===view).control).focus({preventScroll:true});
  }

  async function saveFavorite() {
    if (!selected || !saved || saving || pending) return;
    const id=selected.id;
    saving=true;
    updateActions();
    error.hidden=true;
    try {
      saved=await preferences.favorite(id,!saved.favorites.includes(id));
      if (confirmation.hidden) render();
      else refreshOnClose=view!=='all';
    } catch (failure) {
      if (selected?.id===id) {
        error.textContent=failure.message || 'お気に入りを更新できませんでした。';
        error.hidden=false;
      }
    } finally { saving=false;updateActions(); }
  }

  function render() {
    const term=japaneseSearch(search.value);
    const all=view==='all';
    const ids=all ? stickerScenes.filter(scene=>!category || scene.category===category).map(scene=>character.value+':'+scene.id)
      : (view==='favorite' ? saved?.favorites : saved?.recent) || [];
    const choices=ids.map(findSticker).filter(sticker=>sticker && (!term ||
      japaneseSearch(sticker.scene.label+' '+sticker.scene.keywords+' '+sticker.character.label).includes(term)));
    characterField.hidden=!all;
    filter.hidden=!all;
    for (const tab of tabs) tab.control.setAttribute('aria-pressed',String(tab.id===view));
    for (const item of categories) item.control.setAttribute('aria-pressed',String(item.id===category));
    results.replaceChildren(...choices.map(sticker=>e('button',{type:'button',class:'towa-sticker-choice',
      'data-sticker':sticker.id,'aria-label':all?sticker.scene.label:sticker.character.label+'・'+sticker.scene.label,
      click:event=>openPreview(sticker,event.currentTarget)},stickerArt(sticker))));
    information.textContent=choices.length ? choices.length+'件' : !all && !saved ?
      (failed?'スタンプの設定を読み込めませんでした。':'読み込み中…') : term || all ? '該当するスタンプがありません' :
      view==='favorite'?'お気に入りのスタンプはありません。':'まだ送信したスタンプはありません。';
    results.scrollTop=0;
  }

  send.addEventListener('click',async()=>{
    if (!selected || pending) return;
    pending=true;
    updateActions();
    error.hidden=true;
    confirmation.setAttribute('aria-busy','true');
    try {
      await onSend(selected.id,root);
    } catch (failure) {
      error.textContent=failure.message || 'スタンプを送信できませんでした。';
      error.hidden=false;
    } finally {
      pending=false;
      updateActions();
      confirmation.removeAttribute('aria-busy');
    }
  });

  root.addEventListener('keydown',event=>{
    if (confirmation.hidden) return;
    if (event.key==='Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePreview();
    } else if (event.key==='Tab') {
      const actions=[close,preview,favorite,send].filter(control=>!control.disabled);
      const boundary=event.shiftKey ? actions[0] : actions.at(-1);
      if (document.activeElement===boundary) {
        event.preventDefault();
        (event.shiftKey ? actions.at(-1) : actions[0]).focus();
      }
    }
  });
  character.addEventListener('change',render);
  search.addEventListener('input',render);
  render();
  preferences?.load().then(state=>{
    saved=state;
    if (view!=='all') render();
    updateActions();
  }).catch(()=>{failed=true;if(view!=='all')render();});
  return root;
}
