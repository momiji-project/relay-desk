export const chatWallpapers=Object.freeze([
  {id:'plain',name:'無地'},
  {id:'paper',name:'淡い和紙'},
  {id:'grid',name:'方眼'},
  {id:'dots',name:'小さなドット'},
  {id:'waves',name:'ゆるやかな波'},
  {id:'linen',name:'リネン'},
  {id:'moss-garden',name:'シダの水彩'},
  {id:'evening-cloud',name:'淡い雲'},
  {id:'linen-leaf',name:'オリーブのリネン'}
]);

export function findChatWallpaper(id) {
  return chatWallpapers.find(item=>item.id===id);
}
