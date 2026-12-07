(() => {
  const title=document.querySelector('#help-title'), dialog=document.querySelector('#help-dialog');
  if(!title||!dialog)return;
  const form=document.querySelector('#help-form'), note=document.querySelector('#help-result'), send=document.querySelector('#help-send');
  const labels={problem:'اشکال‌زدایی',support:'پشتیبانی'};
  const aiOption=document.querySelector('#help-ai-option');
  let kind, busy=false, aiEnabled=false;
  async function start(){
    try{
      const data=await fetch('/api/help/config',{cache:'no-store'}).then(r=>r.json());
      if(data.enabled!==true)return;
      aiEnabled=data.aiEnabled===true;
      const nav=document.querySelector('#profile-nav');
      const visibility=()=>{
        const loggedIn=Boolean(nav&&!nav.classList.contains('hidden'));
        document.querySelectorAll('[data-help-area]').forEach(x=>{x.hidden=x.dataset.helpArea!==(loggedIn?'profile':'guest');});
      };
      visibility();
      if(nav)new MutationObserver(visibility).observe(nav,{attributes:true,attributeFilter:['class']});
    }catch{}
  }
  document.querySelectorAll('[data-help-kind]').forEach(button=>button.addEventListener('click',()=>{
    if(busy)return;
    kind=button.dataset.helpKind;
    title.textContent=labels[kind];
    form.reset(); note.textContent=''; send.hidden=false;
    aiOption.hidden=kind!=='problem'||!aiEnabled;
    dialog.showModal();
  }));
  document.querySelector('#help-close').addEventListener('click',()=>{if(!busy)dialog.close();});
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!labels[kind]||send.hidden)return;
    busy=true;send.disabled=true;note.textContent='در حال ثبت…';
    try{
      const fields=new FormData(form);
      const response=await fetch('/api/help/tickets',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind,message:fields.get('message'),contact:fields.get('contact'),aiConsent:!aiOption.hidden&&fields.has('aiConsent')}),signal:AbortSignal.timeout(18000)});
      const body=await response.json();
      if(!response.ok||!body.id)throw Error(body.error||'ثبت درخواست ناموفق بود.');
      const triage=body.triage;
      note.textContent='درخواست ثبت شد. کد پیگیری: '+body.id;
      if(triage?.classification==='guidance')note.textContent+=' · راهنمای پیشنهادی: '+triage.reply;
      if(triage?.classification==='suspected_bug')note.textContent+=' · احتمال باگ: گزارش در صف بررسی است. '+triage.reply;
      if(triage?.classification==='unclear')note.textContent+=' · '+triage.reply;
      send.hidden=true;
    }catch(e){note.textContent=e.name==='TimeoutError'?'پاسخ ثبت نرسید؛ قبل از ارسال دوباره کمی صبر کن.':(e.message||'خطا در اتصال.');}
    finally{busy=false;send.disabled=false;}
  });
  start();
})();
