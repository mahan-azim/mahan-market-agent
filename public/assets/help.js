(() => {
  const title=document.querySelector('#help-title'), dialog=document.querySelector('#help-dialog');
  if(!title||!dialog)return;
  const form=document.querySelector('#help-form'), note=document.querySelector('#help-result'), send=document.querySelector('#help-send');
  const labels={problem:'اشکال‌زدایی',support:'پشتیبانی'};
  const aiOption=document.querySelector('#help-ai-option'), human=document.querySelector('#help-human');
  const clear=document.querySelector('#help-clear'), historyList=document.querySelector('#help-history');
  const input=document.querySelector('#help-message'), nav=document.querySelector('#profile-nav');
  let kind, busy=false, aiEnabled=false, lastGuided='', serial=0;
  function signed(){return Boolean(nav&&!nav.classList.contains('hidden'));}
  function append(text,assistant=false){
    const row=document.createElement('li');
    row.textContent=(assistant?'راهنما: ':'شما: ')+text;
    historyList.appendChild(row);historyList.scrollTop=historyList.scrollHeight;
  }
  async function loadHistory(){
    const seq=++serial;
    historyList.replaceChildren();
    clear.hidden=!signed();
    if(!signed())return;
    try{
      const data=await fetch('/api/help/history?kind='+encodeURIComponent(kind),{cache:'no-store'}).then(r=>r.ok?r.json():null);
      if(!data||seq!==serial||!dialog.open||!signed())return;
      for(const row of data.history||[]){append(row.user_text);append(row.assistant_text,true);}
    }catch{}
  }
  async function start(){
    try{
      const data=await fetch('/api/help/config',{cache:'no-store'}).then(r=>r.json());
      if(data.enabled!==true)return;
      aiEnabled=data.aiEnabled===true;
      const visibility=()=>{
        document.querySelectorAll('[data-help-area]').forEach(x=>{x.hidden=x.dataset.helpArea!==(signed()?'profile':'guest');});
        if(dialog.open && !signed()){++serial;historyList.replaceChildren();clear.hidden=true;}
      };
      visibility();
      if(nav)new MutationObserver(visibility).observe(nav,{attributes:true,attributeFilter:['class']});
    }catch{}
  }
  document.querySelectorAll('[data-help-kind]').forEach(button=>button.addEventListener('click',()=>{
    if(busy)return;
    kind=button.dataset.helpKind;
    title.textContent=labels[kind];
    form.reset();note.textContent='';human.hidden=true;lastGuided='';
    aiOption.hidden=!aiEnabled;
    dialog.showModal();
    loadHistory();
  }));
  document.querySelector('#help-close').addEventListener('click',()=>{if(!busy)dialog.close();});
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('close',()=>{++serial;historyList.replaceChildren();lastGuided='';});
  clear.addEventListener('click',async ()=>{
    if(busy||!signed()||!window.confirm('سابقهٔ راهنمایی هر دو بخش برای این حساب پاک شود؟ گزارش‌های ثبت‌شده در صف جدا هستند.'))return;
    busy=true;clear.disabled=true;
    try{
      const r=await fetch('/api/help/history',{method:'DELETE',cache:'no-store'});
      if(!r.ok)throw Error();
      ++serial;historyList.replaceChildren();lastGuided='';human.hidden=true;
      note.textContent='سابقهٔ گفت‌وگو پاک شد.';
    }catch{note.textContent='پاک کردن سابقه انجام نشد. دوباره امتحان کن.';}
    finally{busy=false;clear.disabled=false;}
  });
  async function submit(forceHuman=false){
    if(busy||!labels[kind])return;
    if(!forceHuman&&!form.reportValidity())return;
    const message=forceHuman?lastGuided:input.value.trim();
    if(!message)return;
    ++serial;
    busy=true;send.disabled=true;human.disabled=true;clear.disabled=true;
    note.textContent=forceHuman?'در حال ثبت برای پشتیبانی انسانی…':'در حال بررسی…';
    try{
      const fields=new FormData(form);
      const response=await fetch('/api/help/tickets',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind,message,aiConsent:!aiOption.hidden&&fields.has('aiConsent'),forceHuman}),signal:AbortSignal.timeout(18000)});
      const body=await response.json();
      if(!response.ok)throw Error(body.error||'ثبت درخواست ناموفق بود.');
      if(body.state==='guided'&&body.triage?.classification==='guidance'){
        append(message);append(body.triage.reply,true);input.value='';lastGuided=message;human.hidden=false;
        note.textContent='اگر این راه حل نکرد، درخواست پشتیبانی انسانی بزن.';
      }else if(body.state==='open'){
        if(!forceHuman)append(message);
        const label=body.triage?.classification==='suspected_bug'?'احتمال باگ وجود دارد. ':'';
        append(label+'درخواست برای بررسی انسانی ثبت شد.',true);
        note.textContent='درخواست ثبت شد.';input.value='';lastGuided='';human.hidden=true;
      }else throw Error('پاسخ درخواست نامعتبر بود.');
    }catch(e){note.textContent=e.name==='TimeoutError'?'پاسخ کامل نرسید؛ قبل از تلاش دوباره کمی صبر کن.':(e.message||'خطا در اتصال.');}
    finally{busy=false;send.disabled=false;human.disabled=false;clear.disabled=false;}
  }
  form.addEventListener('submit',e=>{e.preventDefault();submit();});
  human.addEventListener('click',()=>submit(true));
  start();
})();
