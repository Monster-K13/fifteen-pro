const ASSETS={black:'assets/knight-black.webp',white:'assets/knight-white.webp',video:'assets/intro.mp4'};

/* ====== WEBSITE 2 — same folder, different page ====== */
const SITE2_URL='./watch.html';

const $=s=>document.querySelector(s),cl=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)),ez=t=>{t=cl(t);return t*t*(3-2*t)},s5=t=>{t=cl(t);return t*t*t*(t*(6*t-15)+10)},mix=(a,b,t)=>a+(b-a)*t;
let AR=.683;const root=document.documentElement;let S=0;
function size(){S=Math.min(innerHeight*.42,innerWidth*.85,380);root.style.setProperty('--S',S+'px')}size();
const ik=$('#ik'),kb=$('#kb'),kw=$('#kw');ik.src=kb.src=ASSETS.black;kw.src=ASSETS.white;
/* ---------- scroll flip ---------- */
const fl=$('#flip'),sg=$('#sg'),pn=$('#f'),ht=$('#ht'),inp=$('#u'),msg=$('#msg');
const CB1=[244,244,241],CB2=[10,10,10],CI1=[10,10,10],CI2=[244,244,241];
let prov='',tick=false;
function setProv(v){if(v===prov)return;prov=v;document.querySelectorAll('.pills button').forEach(b=>b.classList.toggle('on',b.dataset.p===v));inp.placeholder=(v==='chess'?'chess.com':'lichess')+' username';msg.textContent=''}
function upd(){tick=false;
 const r=fl.offsetHeight-sg.offsetHeight,p=cl((scrollY-fl.offsetTop)/(r||1));
 const s=s5((p-.12)/.76),th=540*s,c=Math.cos(th*Math.PI/180),a=Math.abs(c),t=ez((s-.55)/.3);
 const L=(x,y)=>x.map((v,i)=>Math.round(mix(v,y[i],t))).join();
 sg.style.setProperty('--bgc',L(CB1,CB2));sg.style.setProperty('--ink',L(CI1,CI2));
 const tf=`translate(-50%,-50%) scaleX(${Math.max(a,.02)})`,fl2=`brightness(${.55+.45*a})`;
 kb.style.transform=kw.style.transform=tf;kb.style.filter=kw.style.filter=fl2;
 kb.style.opacity=c>=0?1:0;kw.style.opacity=c>=0?0:1;
 const pp=ez((p-.02)/.08);pn.style.opacity=pp;pn.style.transform=`translateY(${(1-pp)*30}px)`;pn.style.pointerEvents=pp>.5?'auto':'none';
 ht.style.opacity=1-ez(p/.06);setProv(t>.5?'lichess':'chess')}
addEventListener('scroll',()=>{if(!tick){tick=true;requestAnimationFrame(upd)}},{passive:true});
addEventListener('resize',()=>{size();upd()});
document.querySelectorAll('.pills button').forEach(b=>b.onclick=()=>{const r=fl.offsetHeight-sg.offsetHeight;scrollTo({top:fl.offsetTop+r*(b.dataset.p==='chess'?.1:.95),behavior:'smooth'})});
/* ---------- username form ---------- */
const LIM={chess:[3,25],lichess:[2,20]};
function connectAccount(provider,username){
  if(provider==='lichess'){
    msg.textContent='Lichess isn’t connected yet. Please use chess.com for now.';
    return false;
  }
  document.dispatchEvent(new CustomEvent('knightswatch:connect',{detail:{provider,username}}));
  msg.textContent=`Opening chess.com for ${username}…`;
  const url=new URL(SITE2_URL,location.href);
  url.searchParams.set('provider',provider);
  url.searchParams.set('username',username);
  setTimeout(()=>{location.href=url.toString()},700);
  return true;
}
pn.onsubmit=e=>{e.preventDefault();
 const u=inp.value.trim().replace(/^@/,''),[mn,mx]=LIM[prov],name=prov==='chess'?'chess.com':'lichess';
 if(!new RegExp(`^[A-Za-z0-9_-]{${mn},${mx}}$`).test(u)){
   msg.textContent=`Enter your ${name} username (${mn}–${mx} letters, numbers, - or _).`;return;
 }
 if(prov==='lichess'){connectAccount(prov,u);return;}
 try{localStorage.setItem('kw-acct',JSON.stringify({provider:prov,username:u}))}catch(_){}
 connectAccount(prov,u);
};
try{const sv=JSON.parse(localStorage.getItem('kw-acct'));if(sv&&sv.username)inp.value=sv.username}catch(_){}
/* ---------- intro ---------- */
const vd=$('#vd'),intro=$('#intro'),tn=$('#tn'),gl=$('#gl'),tw=$('#tw'),iw=$('#iw'),tx=tn.getContext('2d'),gx=gl.getContext('2d');
// --- sound for the knight sliding in ---
let _iac=null;
function iac(){if(!_iac){try{_iac=new (window.AudioContext||window.webkitAudioContext)()}catch(e){return null}}if(_iac&&_iac.state==='suspended')_iac.resume().catch(()=>{});return _iac}
function playHoof(){try{if(localStorage.getItem('kw-watch-muted')==='true')return}catch(e){}const ctx=iac();if(!ctx)return;const t0=ctx.currentTime;for(let i=0;i<4;i++){const o=ctx.createOscillator(),g=ctx.createGain();o.type='triangle';o.frequency.setValueAtTime(200-i*18,t0+i*0.16);g.gain.setValueAtTime(0,t0+i*0.16);g.gain.linearRampToValueAtTime(0.09,t0+i*0.16+0.02);g.gain.exponentialRampToValueAtTime(0.0001,t0+i*0.16+0.13);o.connect(g);g.connect(ctx.destination);o.start(t0+i*0.16);o.stop(t0+i*0.16+0.16)}}
let raf,t0,TWd,THd,DD,AA,img;
function finish(){cancelAnimationFrame(raf);intro.remove();root.classList.remove('lock');root.classList.add('ready');scrollTo(0,0);upd()}
function tinit(){TWd=innerWidth<innerHeight?90:176;THd=Math.round(TWd*innerHeight/innerWidth);tn.width=TWd;tn.height=THd;img=tx.createImageData(TWd,THd);DD=new Float32Array(TWd*THd);AA=new Float32Array(TWd*THd);const m=Math.min(TWd,THd)/2;for(let y=0;y<THd;y++)for(let x=0;x<TWd;x++){const dx=(x-TWd/2)/m,dy=(y-THd/2)/m,i=y*TWd+x;DD[i]=Math.hypot(dx,dy);AA[i]=Math.atan2(dy,dx)/Math.PI}}
function tdraw(t){const d=img.data;for(let i=0;i<DD.length;i++){const r=DD[i]+.04,z=.55/r+t*2.2,u=AA[i]*8+t*.35,ch=(Math.floor(z)+Math.floor(u))&1,v=(ch?232:16)*cl((r-.04)*1.7),j=i*4;d[j]=v;d[j+1]=v*.97;d[j+2]=v*.9;d[j+3]=255}tx.putImageData(img,0,0)}
const PA=[...'♜♞♝♛♚♞♜♝♞♛♚♝♞♜♛♞'].map((g,i)=>({g,a:i*2.4,z:(i/16)*.9+.1,w:i%2}));
function gdraw(dt){const W=gl.width,H=gl.height,m=Math.min(W,H);gx.clearRect(0,0,W,H);gx.textAlign='center';gx.textBaseline='middle';gx.lineWidth=2;for(const p of PA){p.z-=dt*.28;p.a+=dt*.3;if(p.z<.1)p.z=1;const s=.1/p.z,r=s*m*.62,x=W/2+Math.cos(p.a)*r*1.1,y=H/2+Math.sin(p.a)*r*1.1;gx.globalAlpha=cl((1-p.z)*3)*cl((1-s)*3+.2);gx.font=(16+s*m*.28)+'px serif';gx.fillStyle=p.w?'#fff':'#111';gx.strokeStyle=p.w?'#111':'#fff';gx.strokeText(p.g,x,y);gx.fillText(p.g,x,y)}}
function run(uv){
 AR=ik.naturalWidth/ik.naturalHeight||AR;const W=innerWidth,H=innerHeight,dpr=Math.min(devicePixelRatio||1,2);if(!uv){vd.pause();vd.style.display='none';tn.style.display=gl.style.display='block';tinit();gl.width=W*dpr;gl.height=H*dpr}
 const Si=Math.min(H*.7,W*.5),sc0=Si/S,kwi=Si*AR,gap=Si*.105;
 iw.style.fontSize='100px';const fs=100*Si/iw.offsetWidth;iw.style.fontSize=fs+'px';const tW=iw.offsetWidth,left=(W-kwi-gap-tW)/2,fx=left+kwi/2-W/2;iw.style.left=(left+kwi+gap)+'px';
 const TR=uv?Math.round((vd.duration||3)*1000)-60:2200,ZM=320,BK=280,KI=900,KH=200,SL=900,HD=1500,AB=800,FD=500,t1=TR+ZM+BK,t2=t1+KI+KH,t3=t2+SL+HD,tE=t3+AB;let last=0,hoofPlayed=false;
 function fr(now){const t=now-t0,dt=Math.min(.05,(t-last)/1000);last=t;
  if(t<TR+ZM){if(!uv){tdraw(t/1000);gdraw(dt)}let z=1,o=1;if(t>TR){const q=(t-TR)/ZM;z=Math.exp(Math.pow(q,1.3)*Math.log(18));o=1-ez((q-.35)/.65)}tw.style.transform=`scale(${z})`;tw.style.opacity=o}else tw.style.display='none';
  let kx=0,ks=sc0,ko=0,p=0;
  if(t>=t1){const q=ez((t-t1)/KI);ko=q;ks=sc0*(.88+.12*q)}
  if(t>=t2){if(!hoofPlayed){hoofPlayed=true;playHoof()}p=ez((t-t2)/SL);kx=fx*p;ks=sc0}
  if(t>=t3){p=1-ez((t-t3)/(AB*.75));const pk=ez((t-t3-AB*.15)/(AB*.85));kx=fx*(1-pk);ks=sc0+(1-sc0)*pk}
  ik.style.opacity=ko;ik.style.transform=`translate(-50%,-50%) translateX(${kx}px) scale(${ks})`;
  iw.style.clipPath=`inset(-30px ${(1-p)*100}% -30px 0)`;iw.style.transform=`translateY(-50%) translateX(${-(1-p)*40}px)`;
  if(t>=tE){intro.style.opacity=1-ez((t-tE)/FD);if(t>=tE+FD)return finish()}
  raf=requestAnimationFrame(fr)}
 requestAnimationFrame(n=>{t0=n;fr(n)})}
root.classList.add('lock');$('#skip').onclick=finish;upd();
let started=false;const go=v=>{if(!started){started=true;run(v)}};
Promise.all([ik,kb,kw].map(i=>i.decode().catch(()=>0))).then(()=>Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,700))])).then(()=>{
 if(matchMedia('(prefers-reduced-motion:reduce)').matches)return finish();
 vd.muted=true;vd.addEventListener('playing',()=>go(true),{once:true});vd.addEventListener('error',()=>go(false));
 vd.src=ASSETS.video;vd.play().catch(()=>go(false));setTimeout(()=>go(false),2500)});
