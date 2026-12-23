/* Shared browser adapter: never handles an identity token or decides ownership. */
(() => {
  let adapter, id=crypto.randomUUID(), revision=0, previous='', timer, saving=false, dirty=false, loading=false, message, button, activeSave, modelWarning=false;
  const source = globalThis.document?.currentScript?.src;
  const logoUrl = source ? new URL('cail-logo-white.png', source).href : '/assets/cail-logo-white.png';
  const config=()=>window.CORPSE_CONFIG||{};
  // Every request is bounded, and a failure keeps its status so the page can say what to do next.
  async function api(path,method='GET',body){
    let response;
    try{response=await fetch(config().workEndpoint+path,{method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(15000)});}
    catch{const error=new Error('Could not reach saved work.');error.status=0;throw error;}
    let value=null;
    try{value=await response.json();}catch{/* an error page, not JSON */}
    if(!response.ok||!value){const error=new Error(value?.error?.message||'Could not save your work.');error.status=response.status||502;throw error;}
    return value;
  }
  // Network trouble and a busy service are tried again twice; everything else waits for the player.
  // Equal content whatever order the store returns its keys in.
  const canon=value=>Array.isArray(value)?value.map(canon):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canon(value[key])])):value;
  const same=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
  const RETRY_MS=[2000,8000];let attempts=0,recover=null;
  function offer(label,action){recover=action;if(button){button.textContent=label;button.hidden=false;}}
  function signInAgain(){window.open('/auth/start?next='+encodeURIComponent(location.pathname),'_blank','noopener');offer('Retry',()=>void save());say('Your poem stays here. Sign in on the new tab, then retry.');}
  function saveCopy(){id=crypto.randomUUID();revision=0;previous='';void save();}
  const say=text=>{if(message)message.textContent=text;};
  async function save(){
    clearTimeout(timer);
    if(!adapter||!config().authenticated||loading)return true;
    if(saving){dirty=true;await activeSave;return save();}
    const content=adapter.snapshot();
    if(!content.contributions.length&&!content.text.trim())return true;
    const serialized=JSON.stringify(content);
    if(serialized===previous)return true;
    saving=true;if(button)button.disabled=true;say('Saving…');
    activeSave=(async()=>{
      try{
        const result=await api('/entries','PUT',{id,app:'cadavre',kind:'poem',title:adapter.title||content.text.trim().split('\n')[0].slice(0,100)||'Untitled poem',content,expectedRevision:revision});
        revision=result.item.revision;previous=serialized;attempts=0;recover=null;if(button)button.hidden=true;say(modelWarning?'Poem saved. Model history wasn’t updated.':'Saved');return true;
      }catch(error){
        // An ended sign-in or a newer copy elsewhere cannot be fixed by sending the same save again.
        if(error.status===401){offer('Sign in again',signInAgain);say('CUNY sign-in ended. Your poem remains here.');return false;}
        // If the store already holds exactly what was sent, the earlier reply was lost: carry on from it.
        if(error.status===409){try{const current=await api('/entries/'+encodeURIComponent(id));if(same(current.item.content,content)){revision=current.item.revision;previous=serialized;attempts=0;recover=null;if(button)button.hidden=true;say('Saved');return true;}}catch{/* fall through to the choice below */}}
        if(error.status===409||error.status===404){offer('Save a copy',saveCopy);say('Poem changed in another tab. Your version remains here; nothing was overwritten.');return false;}
        if((error.status===0||error.status===429||error.status>=500)&&attempts<RETRY_MS.length){const wait=RETRY_MS[attempts++];say('Retrying save…');clearTimeout(timer);timer=setTimeout(()=>void save(),wait);return false;}
        attempts=0;offer('Retry',()=>void save());say(error.message+' Your poem remains here. Select Retry to save.');return false;
      }
      finally{saving=false;if(button)button.disabled=false;}
    })();
    const success=await activeSave;
    if(dirty){dirty=false;if(success)return save();}
    return success;
  }
  window.addEventListener('beforeunload',event=>{
    if(config().authenticated&&adapter&&!loading&&(saving||JSON.stringify(adapter.snapshot())!==previous)){
      const content=adapter.snapshot();if(content.contributions.length||content.text.trim()){event.preventDefault();event.returnValue='';}
    }
  });
  window.CadavreWork={
    id:()=>id,
    // A sheet resumed after a refresh continues the same saved poem.
    state:()=>({id,revision}),
    adopt(value){if(value&&typeof value.id==='string'&&Number.isSafeInteger(value.revision)){id=value.id;revision=value.revision;previous='';}},
    modelRecorded(value){if(value===false){modelWarning=true;say("Model history wasn’t updated. You can continue.");}},
    changed(){if(!adapter||loading)return;clearTimeout(timer);timer=setTimeout(()=>void save(),400);},
    async mount(value){
      adapter=value;
      const bar=document.createElement('nav');bar.id='account-work';bar.className='suite-account suite-nav suite-nav-dark';bar.setAttribute('aria-label','CUNY account');
      const links=document.createElement('div');links.dataset.arcadeHeader='';bar.append(links);
      const games=document.createElement('a');games.href='https://games.ailab-452.workers.dev/';games.dataset.arcadeHome='';
      games.setAttribute('aria-label','CUNY AI Lab Games home');
      const logo=document.createElement('img');logo.src=logoUrl;logo.alt='CUNY AI Lab';logo.width=1154;logo.height=259;
      const title=document.createElement('span');title.textContent='Games';games.append(logo,title);
      games.onclick=async event=>{event.preventDefault();if(await save())location.assign(games.href);};links.append(games);
      const link=document.createElement('a');link.dataset.arcadeAccount='';
      link.href=config().authenticated?'/my-work/':'/auth/start?next='+encodeURIComponent(location.pathname+location.search);link.textContent=config().authenticated?'My work':'CUNY Login';links.append(link);
      if(config().authenticated){
        link.onclick=async event=>{event.preventDefault();if(await save())location.assign(link.href);};
        button=document.createElement('button');button.type='button';button.className='suite-nav-button suite-nav-retry';button.textContent='Retry';button.hidden=true;button.onclick=()=>{const action=recover||(()=>void save());attempts=0;action();};bar.append(button);
        message=document.createElement('span');message.setAttribute('role','status');message.setAttribute('aria-live','polite');bar.append(message);
      }
      document.body.prepend(bar);
      const saved=new URLSearchParams(location.search).get('work');
      if(saved&&config().authenticated){
        loading=true;say('Opening saved work…');
        try{const result=await api('/entries/'+encodeURIComponent(saved));id=result.item.id;revision=result.item.revision;adapter.title=result.item.title;await adapter.restore(result.item.content);previous=JSON.stringify(adapter.snapshot());say('Saved work reopened');}
        catch(error){say(error.message);if(button)button.disabled=true;return false;}
        finally{loading=false;}
      }
      return true;
    },
    async newWork(){if(!await save())return false;id=crypto.randomUUID();revision=0;previous='';modelWarning=false;if(adapter)adapter.title='';return true;},
  };
})();
