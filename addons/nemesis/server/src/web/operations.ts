export const OPERATIONS = String.raw`
  var sensorPlayer='';
  async function sensorsView(root) {
    var status=el('div',{class:'muted',role:'status'});
    var devices=el('div',{class:'sensor-tabs','aria-label':'Player'});
    var search=el('input',{type:'search',placeholder:'Search sensors or entity IDs','aria-label':'Search sensors'});
    var available=el('input',{type:'checkbox'});
    var list=el('div',{class:'sensor-list'});
    var players=[],failed=false,owner=false;
    root.replaceChildren(el('div',{class:'sensor-tabs'},
      el('button',{class:'btn small',text:'Overview',onclick:function(){navigate('operations')}}),
      el('strong',{text:'Sensors'})),devices,
      el('div',{class:'sensor-tabs'},search,el('label',{},available,' Available only')),status,list);
    function missing(s){return s.value==='unavailable'||s.value==='unknown'}
    async function copyId(id){
      try{
        if(navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(id);
        else {
          var tmp=el('textarea',{style:'position:fixed;left:-10000px'});
          tmp.value=id;document.body.append(tmp);
          try{tmp.select();if(!document.execCommand('copy'))throw Error()}finally{tmp.remove()}
        }
        toast('Entity ID copied','ok');
      }catch(e){window.prompt('Copy entity ID',id)}
    }
    function draw(){
      var p=players.find(function(x){return x.id===sensorPlayer})||players[0];
      if(!p){status.textContent='No players paired with this profile.';devices.replaceChildren();list.replaceChildren();return;}
      sensorPlayer=p.id;
      var focus=document.activeElement.dataset.sensor;
      devices.replaceChildren.apply(devices,players.map(function(x){
        return el('button',{class:'btn small'+(x===p?' primary':''),text:x.name+(x.online?' | Online':' | Offline'),
          'aria-pressed':String(x===p),dataset:{sensor:x.id},onclick:function(){sensorPlayer=x.id;draw()}});
      }));
      var q=search.value.trim().toLowerCase();
      var all=p.sensors||[];
      var visible=all.filter(function(s){
        return (!available.checked||!missing(s))&&(s.name+' '+s.entity+' '+s.value).toLowerCase().includes(q);
      });
      var source=p.registered?'Home Assistant entities':failed?'Home Assistant unavailable | direct readings':
        !owner?'Direct readings | open through Home Assistant for entity IDs':'Direct player readings | no linked entities';
      status.textContent=source+' | '+visible.length+' of '+all.length+' shown | '+new Date().toLocaleTimeString();
      var nodes=[];
      if(!all.length)nodes.push(emptyBox('No current readings',p.online?'Waiting for the first report.':'This player is offline.'));
      else if(!visible.length)nodes.push(emptyBox('No matching sensors','Change your search or availability filter.'));
      visible.forEach(function(s){
        var info=el('div',{},el('strong',{text:s.name}));
        if(s.entity)info.append(el('code',{text:s.entity}));
        var v=el('span',{class:missing(s)?'muted':s.value==='on'?'ops-on':'',
          text:s.value+(s.unit&&!missing(s)?' '+s.unit:'')});
        nodes.push(el('div',{class:'sensor-row'},info,v,s.entity?
          el('button',{class:'btn small',text:'Copy ID','aria-label':'Copy '+s.entity,dataset:{sensor:s.entity},onclick:function(){copyId(s.entity)}}):null));
      });
      list.replaceChildren.apply(list,nodes);
      if(focus){
        var target=root.querySelector('[data-sensor="'+focus+'"]');
        if(target)target.focus({preventScroll:true});
      }
    }
    search.oninput=draw;available.onchange=draw;
    async function poll(){
      if(!list.isConnected)return;
      try{
        var data=await api('/operations?sensors=1');
        if(!list.isConnected)return;
        players=data.players;owner=data.control;failed=data.sensorError;draw();
      }catch(err){players=[];devices.replaceChildren();list.replaceChildren();status.textContent='Sensor refresh failed | '+err.message}
      if(list.isConnected)setTimeout(poll,4000);
    }
    await poll();
  }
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
      actions.append(el('button',{class:'btn small',text:'Sensors',dataset:{op:p.id+'sensors'},
        onclick:function(){sensorPlayer=p.id;navigate('sensors')}}));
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
