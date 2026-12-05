export const menuLayouts = Object.freeze({
  single:{label:'全面 1エリア',count:1},
  split:{label:'左右 2エリア',count:2},
  stacked:{label:'上下 2エリア',count:2},
  thirds:{label:'横並び 3エリア',count:3},
  banner:{label:'上段ワイド・下段2分割',count:3},
  sidebar:{label:'左側ワイド・右側2分割',count:3},
  grid4:{label:'2列 × 2段',count:4},
  feature:{label:'上段ワイド・下段3分割',count:4},
  grid5:{label:'上段2分割・下段3分割',count:5},
  grid6:{label:'3列 × 2段',count:6}
});

const layoutForCount = ['', 'single','split','thirds','grid4','grid5','grid6'];
export const menuLayoutForCount = count => layoutForCount[count] || 'grid6';
export const menuAreaLabel = index => 'エリア '+String.fromCharCode(65+index);
