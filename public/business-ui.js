import { e } from './ui.js';
import { menuAreaLabel, menuLayoutForCount, menuLayouts } from './menu-layouts.js';

function httpsLink(value) {
  try {
    const url = new URL(value);
    return url.protocol==='https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function externalLink(url, attrs, ...content) {
  return e('a',{href:url.href,target:'_blank',rel:'noopener noreferrer',...attrs},...content);
}

export function businessCard(card, assetUrl) {
  if (!card) return null;
  const url = httpsLink(card.url);
  const image = card.image && /^[\w-]{1,64}$/.test(card.image) ?
    e('img',{class:'business-card-image',src:assetUrl(card.image),alt:card.alt || card.label || '配信画像',loading:'lazy'}) : null;
  if (!url && !image) return null;
  const label = card.label || url?.hostname;
  return e('div',{class:'business-card'},
    image && (url ? externalLink(url,{class:'business-card-visual','aria-label':label+'を開く'},image) : image),
    url && externalLink(url,{class:'business-card-link'},
      e('span',{},e('strong',{},label),e('small',{},url.hostname)),e('span',{icon:'external','aria-hidden':'true'})));
}

export function richMenuLayout(menu, assetUrl, {insertText,preview=false}={}) {
  const items=menu.items || [];
  const layout=Object.hasOwn(menuLayouts,menu.layout) ? menu.layout : menuLayoutForCount(items.length);
  const imageFor=(id,alt,extra={})=>assetUrl && /^[\w-]{1,64}$/.test(id || '') ?
    e('img',{src:assetUrl(id),alt,loading:'lazy',...extra}) : null;
  const background=imageFor(menu.background,'',{class:'business-menu-art'});
  const tiles=items.map((item,index)=>{
    const action=item.action || 'link';
    const url = httpsLink(item.url);
    const name=item.label || (preview ? menuAreaLabel(index) : '');
    const tile=imageFor(item.image,item.alt || '');
    const arrow=action==='link' && url?'external':action==='text'?'edit':'';
    const content=[tile,name ? e('span',{class:'business-shortcut-caption'},e('span',{},name),
      arrow ? e('span',{icon:arrow,'aria-hidden':'true'}) : null) : null];
    const attrs={class:'business-shortcut'+(background||tile?' illustrated':''),'data-area':String.fromCharCode(97+index)};
    if (preview) return e('div',attrs,...content);
    if (action==='link' && url) return externalLink(url,{...attrs,'aria-label':name},...content);
    if (action==='text' && insertText) return e('button',{...attrs,type:'button','aria-label':name,
      click:()=>insertText(item.text)},...content);
    return e('div',attrs,...content);
  });
  return e('div',{class:'business-shortcuts layout-'+layout+(background?' has-art':''),
    role:'group','aria-label':'公式メニューのエリア'},background,...tiles);
}

export function memberBusinessMenu(menu, assetUrl, changeSubscription, open, insertText) {
  const items = Array.isArray(menu?.items) ? menu.items : [];
  if (!items.length && typeof menu?.subscribed!=='boolean') return null;
  const subscription = typeof menu.subscribed==='boolean' ?
    e('button',{class:'button business-subscription',type:'button','aria-pressed':String(menu.subscribed),
      click:async event=>{
        const control = event.currentTarget;
        control.disabled = true;
        try { await changeSubscription(!menu.subscribed); }
        finally { control.disabled = false; }
      }},menu.subscribed?'個別配信を停止':'個別配信を再開') : null;
  return e('details',{class:'business-member-menu',open:open ?? menu.openByDefault},
    e('summary',{},e('span',{icon:'menu','aria-hidden':'true'}),menu.title || '公式メニュー'),
    e('div',{class:'business-member-menu-body'},items.length ? richMenuLayout(menu,assetUrl,{insertText}) : null,subscription));
}
