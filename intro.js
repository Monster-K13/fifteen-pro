const ASSETS={black:'assets/knight-black.webp',white:'assets/knight-white.webp'};

/* The connect form hands the player to the premium app. */
const SITE2_URL='./premium.html';

const $=s=>document.querySelector(s),cl=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)),ez=t=>{t=cl(t);return t*t*(3-2*t)},s5=t=>{t=cl(t);return t*t*t*(t*(6*t-15)+10)},mix=(a,b,t)=>a+(b-a)*t;
let AR=.683;const root=document.documentElement;let S=0;
function size(){S=Math.min(innerHeight*.42,innerWidth*.85,380);root.style.setProperty('--S',S+'px')}size();
root.classList.add('ready');
const kb=$('#kb'),kw=$('#kw');kb.src=ASSETS.black;kw.src=ASSETS.white;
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
  try{localStorage.setItem('kw-acct',JSON.stringify({provider,username}));localStorage.setItem('kw-chess-username',username)}catch(_){}
  msg.textContent=`Opening your dashboard for ${username}…`;
  const url=new URL(SITE2_URL,location.href);
  url.searchParams.set('username',username);
  setTimeout(()=>{location.href=url.toString()},700);
  return true;
}
pn.onsubmit=e=>{e.preventDefault();
 const u=inp.value.trim().replace(/^@/,''),[mn,mx]=LIM[prov],name=prov==='chess'?'chess.com':'lichess';
 if(!new RegExp(`^[A-Za-z0-9_-]{${mn},${mx}}$`).test(u)){
   msg.textContent=`Enter your ${name} username (${mn}–${mx} letters, numbers, - or _).`;return;
 }
 connectAccount(prov,u);
};
try{const sv=JSON.parse(localStorage.getItem('kw-acct'));if(sv&&sv.username)inp.value=sv.username}catch(_){}
upd();
