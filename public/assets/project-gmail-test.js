(() => {
  const panel=document.querySelector('#project-gmail-test'), nav=document.querySelector('#profile-nav');
  const button=document.querySelector('#project-gmail-test-send'), result=document.querySelector('#project-gmail-test-result');
  if(!panel||!nav||!button||!result)return;
  const endpoint='/api/help/project-gmail-test';
  let checkId=0;
  async function check(){
    const seq=++checkId;
    panel.classList.add('hidden');
    if(nav.classList.contains('hidden'))return;
    try{
      const data=await fetch(endpoint,{cache:'no-store'}).then(r=>r.json());
      if(seq===checkId&&!nav.classList.contains('hidden')&&data.enabled===true)panel.classList.remove('hidden');
    }catch{}
  }
  new MutationObserver(check).observe(nav,{attributes:true,attributeFilter:['class']});
  void check();
  button.addEventListener('click',async()=>{
    button.disabled=true;result.textContent='در حال ارسال ایمیل آزمایشی…';
    try{
      const r=await fetch(endpoint,{method:'POST',cache:'no-store',signal:AbortSignal.timeout(24000)});
      const b=await r.json();
      result.textContent=r.ok&&b.sent===true?'جیمیل ارسال را پذیرفت. صندوق پروژه را برای تأیید دریافت چک کنید.':(b.error||'ارسال تأیید نشد.');
    }catch{result.textContent='ارسال تأیید نشد.';}finally{button.disabled=false;}
  });
})();
