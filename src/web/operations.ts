export const OPERATIONS = String.raw`
  async function operationsView(root) {
    var status = el('div',{class:'muted',role:'status'});
    var grid = el('div',{class:'ops-grid'});
    var note = el('div',{class:'muted'});
    var wrap = el('section',{},status,grid,note);
    root.replaceChildren(wrap);
    function date(ms) { return ms ? new Date(ms).toLocaleString() : 'No report'; }
    function field(k,v) {
      return el('div',{},el('dt',{text:k}),el('dd',{text:v || 'Unknown'}));
    }
    function card(p,control) {
      var actions = el('div',{class:'toolbar'});
      [['diagnose','Diagnostics'],['sync','Sync library'],['check','Check version'],['update','Update']].forEach(function(pair) {
        var b = el('button',{class:'btn small'+(pair[0]==='update'?' primary':''),text:pair[1],
          dataset:{op:p.id+pair[0]},disabled:!control||!p.online||!p.supported,
          onclick:async function(){
            if(pair[0]==='update' && !confirm('Stage the latest signed release on '+p.name+'? Confirm installation on the TV when prompted.'))return;
            b.disabled=true;
            try { await api('/operations/'+p.id+'/'+pair[0],{method:'POST'}); status.textContent=pair[1]+' sent to '+p.name; }
            catch(err){status.textContent=err.message;}
          }});
        actions.append(b);
      });
      var update=p.update || 'No report';
      if(p.update==='downloading')update+=' '+p.progress+'% · attempt '+p.attempt+'/3';
      if(p.update==='permission')update='Allow installs on TV';
      if(p.update==='ready')update='Ready · open player home';
      if(p.update==='installing')update='Confirm on TV';
      return el('article',{class:'ops-card'},
        el('header',{},el('strong',{text:p.name}),el('span',{class:p.online?'ops-on':'muted',text:p.online?'● Online':'○ Offline'})),
        el('div',{class:'muted',text:'Last seen · '+date(p.seen)+(p.earlier?' / '+p.earlier+' earlier pairing'+(p.earlier===1?'':'s'):'')}),
        el('dl',{},field('Installed',p.version),field('Latest release',p.latest),
          field(p.online?'Playback':'Last playback',[p.playback,p.title&&p.title!=='Idle'?p.title:''].filter(Boolean).join(' · ')),
          field('Subtitles',p.subtitles||(p.playback==='stopped'?'Idle':'')),
          field('Library',p.sync?p.sync+' · '+p.items+' titles':''),field('Last sync',date(p.lastSync)),
          field('Free storage',p.diagnosticsAt?(p.freeMb/1024).toFixed(1)+' GB':''),field('Diagnostics',date(p.diagnosticsAt)),
          field('Update',update),field('Last error',p.error||(p.supported?'None reported':''))),
        p.update==='downloading'?el('progress',{value:p.progress,max:100,'aria-label':'Download progress'}):null,
        actions,el('div',{class:'muted',text:!p.supported?'Requires a first report from Player 6.7 or later':p.receipt}));
    }
    async function refresh() {
      if(!wrap.isConnected)return;
      try {
        var result=await api('/operations');
        if(!wrap.isConnected)return;
        var rows=result.players;
        var focused=document.activeElement.dataset.op;
        status.textContent=rows.filter(function(p){return p.online;}).length+' of '+rows.length+' players online · refreshed '+new Date().toLocaleTimeString();
        grid.replaceChildren.apply(grid,rows.map(function(p){return card(p,result.control);}));
        if(!rows.length)grid.append(emptyBox('No paired players','Pair an Android device with this profile to see it here.'));
        if(focused) {var next=grid.querySelector('[data-op="'+focused+'"]');if(next)next.focus({preventScroll:true});}
        note.textContent=result.control?'Android may require confirmation on the TV. Offline values are last known.':'Open the owner console through Home Assistant for controls.';
      } catch(err){status.textContent='Refresh failed · '+err.message;grid.replaceChildren();}
      if(wrap.isConnected)setTimeout(refresh,4000);
    }
    await refresh();
  }
`;
