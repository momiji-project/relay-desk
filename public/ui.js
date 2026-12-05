import { defaultAvatar, findAnimal, isCustomAvatar } from './avatars.js';

const strokes = {
  search:'<circle cx="11" cy="11" r="6.7"/><path d="m16 16 4 4"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  hash:'<path d="m10 3-4 18M18 3l-4 18M4 9h16M3 15h16"/>',
  user:'<circle cx="12" cy="7.7" r="3.4"/><path d="M5 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
  group3:'<circle cx="12" cy="5.2" r="2.3"/><circle cx="5.2" cy="15.2" r="2.3"/><circle cx="18.8" cy="15.2" r="2.3"/><path d="M8 10.9c1-1.3 2.3-1.9 4-1.9s3 .6 4 1.9M2 21c.9-1.4 2-2 3.2-2 1.4 0 2.6.6 3.5 2m6.6 0c.9-1.4 2.1-2 3.5-2 1.2 0 2.3.6 3.2 2M4.2 10.4a8.2 8.2 0 0 1 2.3-3.8m11 0a8.2 8.2 0 0 1 2.3 3.8M10.1 18.5a8.2 8.2 0 0 0 3.8 0"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4M12 17h.01"/>',
  flag:'<path d="M5 21V4m0 1c3-3 6-2 9-1 2 .7 3 .8 5 0v11c-2 .8-3 .7-5 0-3-1-6-2-9 1"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M10 3h4l.7 2.8 2.3 1.3 2.8-.8 2 3.5-2 2.2v2.1l2 2.2-2 3.5-2.8-.8-2.3 1.3L14 23h-4l-.7-2.7L7 19l-2.8.8-2-3.5 2-2.2V12l-2-2.2 2-3.5 2.8.8 2.3-1.3L10 3Z" transform="translate(1 .2) scale(.91)"/>',
  palette:'<path d="M12 3a9 9 0 1 0 0 18h1.1a1.9 1.9 0 0 0 1.4-3.2 1.8 1.8 0 0 1 1.4-3.1H18a3 3 0 0 0 3-3C21 7 17 3 12 3Z"/><path d="M7.5 11h.01M10 7.5h.01m4 0h.01m3 3h.01" stroke-width="2.6"/>',
  grid:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  sparkles:'<path d="m12 3 1.2 3.1L16 7.4l-2.8 1.2L12 12l-1.2-3.4L8 7.4l2.8-1.3L12 3Zm6 8 1 2.2 2 1-2 1-1 2.3-1-2.3-2-1 2-1 1-2.2ZM6 13l1.4 3.2L10 17.5l-2.6 1.3L6 22l-1.4-3.2L2 17.5l2.6-1.3L6 13Z"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  mute:'<path d="M18 13V8a6 6 0 0 0-9.4-5m-2.6 4v1c0 7-3 7-3 9h14m-7 3a2 2 0 0 0 4 0M3 3l18 18"/>',
  star:'<path d="m12 3 2.8 5.9 6.5.9-4.7 4.6 1.1 6.5-5.7-3-5.7 3 1.1-6.5-4.7-4.6 6.5-.9L12 3Z"/>',
  pin:'<path d="m15 3 6 6-3 1-3 3-1 5-8-8 5-1 3-3 1-3ZM10 14l-6 6"/>',
  x:'<path d="m6 6 12 12M18 6 6 18"/>',
  smile:'<circle cx="12" cy="12" r="9"/><path d="M8 14a4.5 4.5 0 0 0 8 0M9 9h.01m6 0h.01"/>',
  send:'<path d="m21 3-7 18-3.3-7.7L3 10l18-7ZM11 13l5-5"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  lock:'<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4m-4 4v2"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  reply:'<path d="m10 6-6 6 6 6M4 12h10a6 6 0 0 1 6 6"/>',
  edit:'<path d="m14 6 4 4m-13 9 4-1L20 7a1.4 1.4 0 0 0 0-2l-1-1a1.4 1.4 0 0 0-2 0L6 15l-1 4Z"/>',
  more:'<path d="M5 12h.01m7 0h.01m7 0h.01" stroke-width="3"/>',
  chat:'<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H4l1.7-3A7.5 7.5 0 0 1 12.5 4h.5a7 7 0 0 1 7 7.5Z"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  logout:'<path d="M10 19H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5m4 3 4 4-4 4m-6-4h12"/>'
  ,at:'<circle cx="12" cy="12" r="4"/><path d="M16 8v6a2 2 0 0 0 4 0v-2a8 8 0 1 0-3.4 6.5"/>'
  ,paperclip:'<path d="m20.5 11.5-8.8 8.8a5 5 0 0 1-7.1-7.1l9.2-9.1a3.5 3.5 0 0 1 5 5l-9.2 9.1a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'
  ,download:'<path d="M12 3v12m-5-5 5 5 5-5M5 20h14"/>'
  ,upload:'<path d="M12 16V4m-5 5 5-5 5 5M5 20h14"/>'
  ,link:'<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.1 1M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.1-1"/>'
  ,image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-5-5L5 20"/>'
  ,video:'<rect x="3" y="5" width="15" height="14" rx="2"/><path d="m18 10 3-2v8l-3-2v-4Z"/>'
  ,file:'<path d="M6 3h8l4 4v14H6V3Zm8 0v5h5"/>'
  ,note:'<path d="M5 3h14v18H5V3Zm4 5h6m-6 4h6m-6 4h4"/>'
  ,tasks:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m8 8 1.5 1.5L12 7m-4 7 1.5 1.5L12 13m2-4h3m-3 6h3"/>'
  ,panel:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>'
  ,external:'<path d="M14 4h6v6m0-6-9 9M19 13v6H5V5h6"/>'
  ,checkCircle:'<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>'
};

export const $ = (id) => document.getElementById(id);
export function icon(name) {
  return '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'+(strokes[name] || '')+'</svg>';
}
export function e(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key,value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'click') node.addEventListener('click',value);
    else if (key === 'icon') node.insertAdjacentHTML('beforeend',icon(value));
    else node.setAttribute(key,value === true ? '' : value);
  }
  node.append(...children.filter(child => child !== undefined && child !== null && child !== false));
  return node;
}
export function avatar(person, size='', short=false) {
  const preview = person?.avatarImage;
  const stored = isCustomAvatar(person?.avatar);
  if (preview || stored) {
    const prefix = /^\/demo\/?$/.test(location.pathname) ? '/demo' : '';
    const source = preview ? 'data:image/png;base64,' + preview : prefix + '/api/avatars/' + person.avatar;
    const image = e('img',{src:source,alt:'',decoding:'async',draggable:'false'});
    const frame = e('span',{class:'avatar photo-avatar '+size,'aria-hidden':'true'},image);
    image.addEventListener('error',() => frame.replaceWith(avatar({avatar:defaultAvatar},size,short)),{once:true});
    return frame;
  }
  const name = person?.name || person?.title || 'メンバー';
  const initial = Array.from(name.trim())[0] || '?';
  const color = Number.isInteger(person?.color) && person.color >= 0 && person.color <= 5 ? person.color : 0;
  const animal = findAnimal(person?.avatar);
  if (animal) return e('span',{class:'avatar animal-avatar '+size,'aria-hidden':'true','data-col':animal.col,'data-row':animal.row});
  const custom = person?.avatarEmoji;
  return e('span',{class:'avatar c'+color+' '+size+(custom?' custom avatar-'+person?.avatar:''),'aria-hidden':'true'},
    custom || (short ? initial : Array.from(name.split(' ')[0]).slice(0,2).join('')));
}
export function button(label, onClick, options = {}) {
  const {icon:svg, class:classes, ...attributes} = options;
  return e('button',{type:'button',class:classes || 'button',click:onClick,icon:svg,...attributes},label);
}
export function iconButton(label, svg, onClick, attributes = {}) {
  return button('',onClick,{icon:svg,class:'icon','aria-label':label,title:label,...attributes});
}
export function excerpt(value, max=100) {
  const chars = Array.from(value || '');
  return chars.length <= max ? chars.join('') : chars.slice(0,max).join('')+'…';
}
export const formatTime = at => new Intl.DateTimeFormat('ja-JP',{hour:'2-digit',minute:'2-digit',hour12:false}).format(at);
export const formatDate = at => {
  const day = new Date(at);
  const label = new Intl.DateTimeFormat('ja-JP',{month:'long',day:'numeric',weekday:'short'}).format(day);
  return day.toDateString() === new Date().toDateString() ? '今日 · '+label : label;
};
for (const node of document.querySelectorAll('[data-icon]')) node.innerHTML = icon(node.dataset.icon);
