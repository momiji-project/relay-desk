const strokes = {
  search:'<circle cx="11" cy="11" r="6.7"/><path d="m16 16 4 4"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  bookmark:'<path d="M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4-6 4Z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  hash:'<path d="m10 3-4 18M18 3l-4 18M4 9h16M3 15h16"/>',
  user:'<circle cx="12" cy="7.7" r="3.4"/><path d="M5 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4M12 17h.01"/>',
  grid:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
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
  const name = person?.name || person?.title || 'メンバー';
  const initial = Array.from(name.trim())[0] || '?';
  const color = Number.isInteger(person?.color) && person.color >= 0 && person.color <= 5 ? person.color : 0;
  return e('span',{class:'avatar c'+color+' '+size,'aria-hidden':'true'},short ? initial : Array.from(name.split(' ')[0]).slice(0,2).join(''));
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
