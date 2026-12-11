import {actions,button,el,h,option,p,panel,stationStates,states} from './ui.js';

export function stations(host,list,events) {
  const groups=new Map(list.groups.map(row=>[row.id,row]));
  const cards=list.stations.map(item=>{
    const lines=[h(3,item.name),
      p(stationStates[item.status],{'data-station-status':item.id})];
    const occupant=item.group?groups.get(item.group):null;
    if (occupant) {
      lines.push(p('占用 · '+occupant.label+' · '+states[occupant.state],{'data-occupant':item.id}));
      const targets=list.stations.filter(target=>target.id!==item.id&&target.status==='available'&&!target.group);
      if (targets.length) {
        const select=el('select',{'data-move-target':item.group},
          ...targets.map(target=>option(target.id,target.name)));
        lines.push(el('label',{},'转入工位',select),
          actions(button('办理转台',()=>events.move(item.group,select.value,occupant.revision),{'data-move':item.group})));
      } else {
        lines.push(p('暂无可用空闲工位。',{class:'note'}));
      }
    } else {
      lines.push(p('空闲',{class:'note','data-empty':item.id}));
    }
    lines.push(actions(item.status==='available'
      ? button('报修停用',()=>events.stationOp(item.id,'disable'),{'data-disable':item.id,class:'alt'})
      : button('恢复可用',()=>events.stationOp(item.id,'enable'),{'data-enable':item.id,class:'alt'})));
    return panel(...lines);
  });
  host.replaceChildren(h(2,'工位看板',{'data-stations':true}),...cards);
}
