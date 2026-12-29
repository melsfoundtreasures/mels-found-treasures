/* Found Treasures projected sales — independent of inventory and recorded sales. */
(function(){
'use strict';
const round=x=>Math.round(x+1e-8);
const usd=c=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const defaults={title:'',cost:'',purchaseTax:'0',price:'',shippingIn:'0',shippingCost:'0',other:'0',buyerTax:'7',taxShipping:true,feePlan:'standard',fee:'13.6',ad:'0',margin:'25',comps:''};
const presets={standard:13.6,media:15.3,collectibles:13.25,custom:null};
function calc(v,price){
 const revenue=price+v.shippingIn;
 const buyerTax=round((price+(v.taxShipping?v.shippingIn:0))*v.buyerTax/100);
 const base=revenue+buyerTax;
 const purchaseTax=round(v.cost*v.purchaseTax/100);
 const variable=v.feePlan==='custom'?base*v.fee/100:Math.min(750000,base)*v.fee/100+Math.max(0,base-750000)*.0235;
 const ebay=base>0?round(variable)+(base<=1000?30:40):0;
 const ad=round(base*v.ad/100);
 const profit=revenue-v.cost-purchaseTax-v.shippingCost-v.other-ebay-ad;
 return {revenue,buyerTax,base,purchaseTax,ebay,ad,profit,margin:revenue>0?profit/revenue*100:null};
}
// Solve separately on each fee band to account for the $10 per-order fee jump
// and the reduced rate above $7,500. Search in whole cents, including rounding.
function target(v){
 const max=100000000; // configurable calculator limit: $1 million
 const total=p=>calc(v,p).base;
 const cuts=[0,max+1];
 for(const threshold of [0,1000,750000]){
  if(total(0)<=threshold&&total(max)>threshold){
   let lo=0,hi=max;
   while(lo<hi){const m=Math.floor((lo+hi)/2);if(total(m)>threshold)hi=m;else lo=m+1;}
   cuts.push(lo);
  }
 }
 cuts.sort((a,b)=>a-b);
 const pTax=round(v.cost*v.purchaseTax/100),fixed=v.cost+pTax+v.shippingCost+v.other;
 const k=1+v.buyerTax/100,b=v.shippingIn+(v.taxShipping?v.shippingIn*v.buyerTax/100:0);
 const meets=p=>{const r=calc(v,p);return r.revenue>0&&r.profit*100+1e-6>=r.revenue*v.margin;};
 let iterations=0;
 for(let i=0;i<cuts.length-1;i++){
  let a=cuts[i],z=cuts[i+1]-1;if(a>z)continue;
  if(meets(a))return a;
  const base=total(a),rate=base>750000&&v.feePlan!=='custom'?2.35:v.fee;
  const offset=base>750000&&v.feePlan!=='custom'?750000*(v.fee-2.35)/100:0;
  const order=base>0?(base<=1000?30:40):0;
  const combined=base>0?(rate+v.ad)/100:0;
  const slope=1-v.margin/100-combined*k;
  const constant=(1-v.margin/100)*v.shippingIn-fixed-combined*b-offset-order;
  // Rounding of buyer tax, final fee and advertising can shift the boundary
  // by at most two cents in profit, even when several fees round together.
  const err=2+combined;
  if(slope>0){
   a=Math.max(a,Math.floor((-constant-err)/slope));
   z=Math.min(z,Math.max(a,Math.ceil((-constant+err)/slope)+2));
  }else if(slope<0){
   z=Math.min(z,Math.ceil((-constant-err)/slope));
  }else if(constant < -err)continue;
  for(let p=Math.max(0,a);p<=z;p++){if(++iterations>50000)return undefined;if(meets(p))return p;}
 }
 return null;
}
function readNumbers(raw,needPrice=false){
 const v={feePlan:raw.feePlan,taxShipping:!!raw.taxShipping};
 if(!(v.feePlan in presets))return null;
 for(const key of ['cost','purchaseTax','price','shippingIn','shippingCost','other','buyerTax','fee','ad','margin']){
  if(key==='price'&&!needPrice&&String(raw[key]??'').trim()===''){v.price=null;continue;}
  const str=String(raw[key]??'').trim(),n=Number(str);
  const isRate=['purchaseTax','buyerTax','fee','ad','margin'].includes(key);
  if(!str||!/^\d+(?:\.\d{0,2})?$|^\.\d{1,2}$/.test(str)||!Number.isFinite(n)||n<0||n>(isRate?100:1000000)||(key==='margin'&&n>=100))return null;
  v[key]=isRate?n:round(n*100);
 }
 if(v.feePlan!=='custom')v.fee=presets[v.feePlan];
 return v;
}
function compStats(text,threshold){
 if(!text.trim())return null;
 const parts=text.trim().split(/[\s,;]+/);
 if(parts.length>100||parts.some(p=>!/^\$?\d+(?:\.\d{1,2})?$/.test(p)||Number(p.replace('$',''))<=0||Number(p.replace('$',''))>1000000))return {invalid:true};
 const sorted=parts.map(p=>round(Number(p.replace('$',''))*100)).sort((a,b)=>a-b),n=sorted.length,m=Math.floor(n/2),median=round(n%2?sorted[m]:(sorted[m-1]+sorted[m])/2);
 return {n,median,min:sorted[0],max:sorted[n-1],atTarget:threshold==null?null:sorted.filter(p=>p>=threshold).length};
}
if(typeof module!=='undefined'&&module.exports){module.exports={calc,target,readNumbers,compStats,defaults};return;}
const nav=document.querySelector('.topbar .action-row');if(!nav||document.getElementById('projectedSalesBtn'))return;
const style=document.createElement('style');style.textContent=`
#projectedSalesDialog{width:min(810px,calc(100% - 20px));max-height:94dvh;padding:0;background:var(--panel);color:var(--text);overflow:auto}
#projectedSalesDialog [hidden]{display:none!important}
#projectedSalesDialog .ps-body{padding:16px clamp(12px,3vw,24px) 24px;display:grid;gap:14px}
#projectedSalesDialog .ps-head{position:sticky;top:0;z-index:2;background:var(--panel);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:8px}
#projectedSalesDialog h2,#projectedSalesDialog h3,#projectedSalesDialog p{margin:0}
#projectedSalesDialog h3{font-size:1rem}
#projectedSalesDialog .ps-section{padding:14px;border:1px solid var(--line);border-radius:12px;display:grid;gap:10px;min-width:0}
#projectedSalesDialog .ps-results{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
#projectedSalesDialog .ps-stat{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:12px;min-width:0}
#projectedSalesDialog .ps-stat span{display:block;color:var(--muted);font-size:.77rem;margin-bottom:5px}
#projectedSalesDialog .ps-stat strong{display:block;font-size:clamp(1.25rem,5.1vw,1.8rem);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
#projectedSalesDialog .ps-target{border-color:#298654}
#projectedSalesDialog .ps-target strong,.ps-pos{color:#86efac}
#projectedSalesDialog .ps-neg{color:#fca5a5}
#projectedSalesDialog .ps-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
#projectedSalesDialog input,#projectedSalesDialog textarea,#projectedSalesDialog select{width:100%;min-width:0}
#projectedSalesDialog .ps-check{display:flex;align-items:center;gap:8px}
#projectedSalesDialog .ps-check input{width:18px;height:18px}
#projectedSalesDialog .ps-line{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:.89rem}
#projectedSalesDialog .ps-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
#projectedSalesDialog .ps-actions a{color:#93c5fd;text-decoration:underline}
#projectedSalesDialog .ps-note{font-size:.8rem;color:var(--muted);line-height:1.42}
#projectedSalesDialog .ps-photo{width:min(240px,100%);max-height:180px;object-fit:contain;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
#projectedSalesDialog .ps-status{padding:10px;border-radius:10px;background:var(--panel2);line-height:1.42;font-size:.86rem}
#projectedSalesDialog .ps-list{display:grid;gap:8px}
#projectedSalesDialog .ps-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;border-top:1px solid var(--line);padding-top:8px}
#projectedSalesDialog .ps-row button:first-child{text-align:left;overflow-wrap:anywhere}
#projectedSalesDialog details summary{cursor:pointer;font-weight:700}
#projectedSalesDialog details[open] summary{margin-bottom:10px}
@media(max-width:400px){#projectedSalesDialog .ps-grid{gap:8px}#projectedSalesDialog .ps-section{padding:10px}#projectedSalesDialog .ps-stat{padding:10px}#projectedSalesDialog .ps-head h2{font-size:1.2rem}}
`;document.head.append(style);
const dialog=document.createElement('dialog');dialog.className='modal';dialog.id='projectedSalesDialog';dialog.setAttribute('aria-labelledby','psTitle');
dialog.innerHTML=`<header class="ps-head"><h2 id="psTitle">Projected sale</h2><button type="button" class="icon-btn" id="psClose" aria-label="Close projected sale">✕</button></header>
<div class="ps-body">
<div class="ps-results">
 <div class="ps-stat ps-target"><span id="psTargetLabel">Minimum price for 25% margin</span><strong id="psTarget">—</strong><small class="ps-note">Item price, before buyer shipping</small></div>
 <div class="ps-stat"><span>Projected profit</span><strong id="psProfit">—</strong><small class="ps-note" id="psMargin">Enter expected sale price</small></div>
</div>
<div class="ps-status" id="psLikelihood" role="status">Enter cost and comparable sold prices to assess the target.</div>
<section class="ps-section">
 <h3>Item</h3><label>Item title / search keywords<input data-ps="title" maxlength="180" placeholder="Brand, model, item name"></label>
 <img class="ps-photo" id="psPhoto" alt="Photo of projected item" hidden>
 <div class="ps-actions"><label class="secondary file-label">Take photo<input id="psCamera" type="file" accept="image/*" capture="environment" hidden></label><label class="secondary file-label">Choose photo<input id="psLibrary" type="file" accept="image/*" hidden></label><button type="button" class="ghost" id="psRemovePhoto" hidden>Remove photo</button></div>
 <p class="ps-note" id="psPhotoStatus">Optional reference photo; enter comparable prices separately.</p>
 <div class="ps-grid">
 <label>Purchase cost ($)<input data-ps="cost" type="number" min="0" max="1000000" step=".01" inputmode="decimal" placeholder="0.00"></label>
 <label>Purchase sales tax (%)<input data-ps="purchaseTax" type="number" min="0" max="100" step=".01" inputmode="decimal"></label>
 <label>Expected selling price ($)<input data-ps="price" type="number" min="0" max="1000000" step=".01" inputmode="decimal" placeholder="Optional"></label>
 <label>Your shipping cost ($)<input data-ps="shippingCost" type="number" min="0" max="1000000" step=".01" inputmode="decimal"></label>
 <label>Buyer pays shipping ($)<input data-ps="shippingIn" type="number" min="0" max="1000000" step=".01" inputmode="decimal"></label>
 <label>Other costs / packing ($)<input data-ps="other" type="number" min="0" max="1000000" step=".01" inputmode="decimal"></label>
 </div>
 <p class="ps-note">Set purchase tax to 0 if cost already includes tax or no purchase tax applies. For free shipping, leave buyer shipping at 0.</p>
</section>
<section class="ps-section">
 <h3>eBay fees &amp; target</h3>
 <label>Fee schedule<select data-ps="feePlan"><option value="standard">Most categories — 13.6%</option><option value="media">Books, magazines &amp; most media — 15.3%</option><option value="collectibles">Select cards, comics, coins — 13.25%</option><option value="custom">Custom category / store rate</option></select></label>
 <div class="ps-grid">
 <label>Final value fee (%)<input data-ps="fee" type="number" min="0" max="100" step=".01" inputmode="decimal"></label>
 <label>Promoted listing fee (%)<input data-ps="ad" type="number" min="0" max="100" step=".01" inputmode="decimal"></label>
 <label>Estimated buyer sales tax (%)<input data-ps="buyerTax" type="number" min="0" max="100" step=".01" inputmode="decimal"></label>
 <label>Target net margin (%)<input data-ps="margin" type="number" min="0" max="99.99" step=".01" inputmode="decimal"></label>
 </div>
 <label class="ps-check"><input data-ps="taxShipping" type="checkbox"> Include charged shipping in taxable amount</label>
 <p class="ps-note">Default fee schedule is non-Store / Starter Store. Rates vary by category and subscription; choose Custom for your rate. Buyer tax is an adjustable estimate, not seller revenue. One item's order fee is included. Promoted fee assumes an attributed sale. <a style="color:#93c5fd" href="https://www.ebay.com/help/selling/fees/selling-fees?id=4822" target="_blank" rel="noopener noreferrer">eBay fee schedule</a>.</p>
</section>
<section class="ps-section">
 <h3>Can it sell for the target price?</h3>
 <div class="ps-actions"><a id="psActive" target="_blank" rel="noopener noreferrer">Active listings</a><a id="psSold" target="_blank" rel="noopener noreferrer">Sold listings</a><a href="https://www.ebay.com/sh/research" target="_blank" rel="noopener noreferrer">Product Research</a></div>
 <label>Comparable sold item prices ($, excluding shipping)<textarea data-ps="comps" rows="3" maxlength="1800" placeholder="Example: 29.99, 34.50, 39.99"></textarea></label>
 <p id="psCompsStatus" class="ps-note">Enter actual comparable sold item prices; use similar condition and buyer shipping terms.</p>
 <button type="button" class="secondary" id="psUseMedian" disabled>Use sold median as expected price</button>
 <p class="ps-note">Assessment uses the sold-price sample, not a guarantee or sell-through prediction. Active asking prices alone do not establish demand.</p>
</section>
<section class="ps-section" id="psBreakdown">
 <h3>Estimated sale breakdown</h3>
 <div id="psBreakdownRows"></div><p class="ps-note">Net profit before income tax and overhead. Margin = profit ÷ item price plus buyer-paid shipping. Actual eBay charges and buyer taxes may differ.</p>
</section>
<div class="ps-status" id="psMessage" role="status" hidden></div>
<div class="ps-actions"><button class="primary" type="button" id="psSave">Save estimate</button><button class="secondary" type="button" id="psNew">New estimate</button></div>
<section class="ps-section"><h3>Saved estimates</h3><p class="ps-note">Estimates and photos are saved on this device only, separately from inventory and completed sales.</p><div id="psSaved" class="ps-list"></div></section>
</div>`;
document.body.append(dialog);
const $=id=>document.getElementById(id),fields=Object.fromEntries([...dialog.querySelectorAll('[data-ps]')].map(x=>[x.dataset.ps,x]));
const launcher=document.createElement('button');launcher.id='projectedSalesBtn';launcher.className='secondary';launcher.type='button';launcher.textContent='Projected Sale';const anchor=$('addItemBtn');if(anchor)anchor.after(launcher);else nav.prepend(launcher);
let photo='',editing=null,busy=false,storageKey='',records=[],storageOK=true,dirty=false,lastStats=null;
function collect(){return Object.fromEntries(Object.entries(fields).map(([k,e])=>[k,e.type==='checkbox'?e.checked:e.value]));}
function setForm(raw=defaults){for(const [key,element] of Object.entries(fields)){const value=raw[key]??defaults[key];if(element.type==='checkbox')element.checked=!!value;else element.value=value;}}
function photoRender(){const img=$('psPhoto');img.hidden=!photo;$('psRemovePhoto').hidden=!photo;if(photo)img.src=photo;else img.removeAttribute('src');}
function message(text){$('psMessage').hidden=!text;$('psMessage').textContent=text||'';}
function row(label,value){const r=document.createElement('div');r.className='ps-line';const l=document.createElement('span');l.textContent=label;const b=document.createElement('strong');b.textContent=value;r.append(l,b);return r;}
function refresh(){
 const raw=collect(),v=readNumbers(raw),q=raw.title.trim(),url=new URL('https://www.ebay.com/sch/i.html');url.searchParams.set('_nkw',q);$('psActive').href=url.href;url.searchParams.set('LH_Complete','1');url.searchParams.set('LH_Sold','1');$('psSold').href=url.href;
 fields.fee.readOnly=raw.feePlan!=='custom';$('psTargetLabel').textContent='Minimum price for '+(raw.margin||25)+'% margin';
 const t=v?target(v):null,result=v&&v.price!==null?calc(v,v.price):null;
 $('psTarget').textContent=v?(t===undefined?'Check rates':t===null?'Not achievable':usd(t)):'—';
 $('psProfit').textContent=result?usd(result.profit):'—';$('psProfit').className=result?(result.profit>=0?'ps-pos':'ps-neg'):'';
 $('psMargin').textContent=result&&result.margin!==null?result.margin.toFixed(1)+'% net margin':result?'No revenue':'Enter expected sale price';
 $('psBreakdownRows').replaceChildren(...(result?[
 row('Item price',usd(v.price)),row('Buyer shipping',usd(v.shippingIn)),row('Seller revenue',usd(result.revenue)),
 row('Buyer sales tax (eBay collects)',usd(result.buyerTax)),row('Fee calculation base',usd(result.base)),
 row('Purchase cost','−'+usd(v.cost)),row('Purchase sales tax','−'+usd(result.purchaseTax)),
 row('eBay final value fee + order fee','−'+usd(result.ebay)),row('Promoted listing fee','−'+usd(result.ad)),
 row('Your shipping cost','−'+usd(v.shippingCost)),row('Other costs','−'+usd(v.other)),row('Projected profit',usd(result.profit))
 ]:v?[row('Purchase cost + tax',usd(v.cost+round(v.cost*v.purchaseTax/100))),row('Target margin',v.margin+'%'),row('At minimum price, profit',t!=null?usd(calc(v,t).profit):'—')]:[row('Enter a valid purchase cost and fee inputs','—')]));
 const stats=compStats(raw.comps,t??null);lastStats=stats;
 $('psUseMedian').disabled=!stats||!!stats.invalid;
 $('psCompsStatus').textContent=!stats?'Enter actual comparable sold item prices; use similar condition and buyer shipping terms.':stats.invalid?'Enter up to 100 positive prices, separated by commas or spaces.':stats.n+' sold comp'+(stats.n===1?'':'s')+' · Median '+usd(stats.median)+' · Range '+usd(stats.min)+' – '+usd(stats.max)+(t==null?'':' · '+stats.atTarget+'/'+stats.n+' met the target');
 let likelihood;
 if(!v)likelihood='Enter a valid purchase cost and fee inputs to calculate the minimum price.';
 else if(t===undefined)likelihood='The fee and target rates are too close to calculate reliably. Review the rates.';
 else if(t===null)likelihood='No selling price within the calculator limit ($1 million) reaches this margin with these inputs.';
 else if(!stats||stats.invalid)likelihood='Price likelihood unknown — enter comparable sold prices to assess '+usd(t)+'.';
 else if(stats.n<3)likelihood='Limited evidence — '+stats.atTarget+' of '+stats.n+' sold comps reached '+usd(t)+'. Add at least 3 comparable sales.';
 else if(stats.atTarget>=Math.ceil(stats.n*0.6))likelihood='Likely price point — '+stats.atTarget+' of '+stats.n+' comparable sales met or exceeded '+usd(t)+'.';
 else if(stats.atTarget>0)likelihood='Possible, but less supported — only '+stats.atTarget+' of '+stats.n+' comparable sales reached '+usd(t)+'.';
 else likelihood='Unlikely at the target price — none of '+stats.n+' comparable sales reached '+usd(t)+'.';
 $('psLikelihood').textContent=likelihood;
 $('psSave').disabled=busy||!v||!!stats?.invalid;
}
function ownerKey(){let id='';try{id=typeof session!=='undefined'?session?.user?.id||'':'';}catch{}if(!id){try{id=typeof TARGET_USER!=='undefined'?TARGET_USER:'';}catch{}}return 'ft_projection_v1:'+String(id||'device');}
function loadRecords(){storageOK=true;try{const data=JSON.parse(localStorage.getItem(storageKey)||'[]');return Array.isArray(data)?data.filter(r=>typeof r.id==='string'&&r.raw&&typeof r.photo==='string'):[];}catch{storageOK=false;return [];}}
function writeRecords(next){if(!storageOK){message('Saved estimates could not be read. Nothing was overwritten.');return false;}try{localStorage.setItem(storageKey,JSON.stringify(next));records=next;return true;}catch{message('Could not save on this device. Storage may be full or unavailable.');return false;}}
function savedRender(){
 const list=$('psSaved');list.replaceChildren();
 if(!records.length){const p=document.createElement('p');p.className='ps-note';p.textContent=storageOK?'No saved estimates yet.':'Saved estimates are unavailable.';list.append(p);return;}
 records.forEach(r=>{
  const wrap=document.createElement('div');wrap.className='ps-row';const load=document.createElement('button');load.type='button';load.className='secondary';const v=readNumbers(r.raw),t=v?target(v):null;load.textContent=(r.raw.title||'Untitled item')+(t==null?'':' · target '+usd(t));load.onclick=()=>{if(dirty&&!confirm('Discard the unsaved changes?'))return;editing=r.id;setForm(r.raw);photo=r.photo;photoRender();dirty=false;refresh();message('Estimate loaded.');dialog.scrollTop=0;};
  const del=document.createElement('button');del.type='button';del.className='ghost danger';del.textContent='Delete';del.onclick=()=>{if(!confirm('Delete this saved estimate?'))return;if(writeRecords(records.filter(x=>x.id!==r.id))){if(editing===r.id){editing=null;dirty=true;}savedRender();message('Saved estimate deleted.');}};wrap.append(load,del);list.append(wrap);
 });
}
function reset(){setForm();photo='';editing=null;dirty=false;photoRender();refresh();message('');}
launcher.addEventListener('click',()=>{const key=ownerKey();if(key!==storageKey){storageKey=key;records=loadRecords();reset();}else records=loadRecords();savedRender();dialog.showModal();refresh();});
$('psClose').onclick=()=>dialog.close();
$('psNew').onclick=()=>{if(busy)return;if(dirty&&!confirm('Discard the unsaved changes?'))return;reset();dialog.scrollTop=0;};
fields.feePlan.addEventListener('change',()=>{const val=presets[fields.feePlan.value];if(val!==null&&val!==undefined)fields.fee.value=String(val);refresh();});
for(const input of Object.values(fields)){input.addEventListener('input',()=>{dirty=true;message('');refresh();});input.addEventListener('change',()=>{dirty=true;refresh();});}
$('psUseMedian').onclick=()=>{if(lastStats&&!lastStats.invalid){fields.price.value=(lastStats.median/100).toFixed(2);dirty=true;refresh();}};
$('psSave').onclick=()=>{
 if(busy)return;const raw=collect(),v=readNumbers(raw);if(!v)return message('Check the cost and fee inputs.');
 if(compStats(raw.comps,null)?.invalid)return message('Check the comparable sold prices.');
 const id=editing||String(Date.now())+'-'+Math.random().toString(36).slice(2),next=[{id,raw,photo},...records.filter(r=>r.id!==id)];
 if(next.length>25)return message('Delete an older estimate before saving more than 25.');
 if(writeRecords(next)){editing=id;dirty=false;savedRender();message('Estimate saved on this device.');}
};
async function choosePhoto(event){
 const file=event.target.files?.[0];event.target.value='';if(!file||busy)return;
 if(!file.type.startsWith('image/'))return message('Choose an image file.');
 busy=true;$('psCamera').disabled=$('psLibrary').disabled=true;refresh();$('psPhotoStatus').textContent='Preparing photo…';
 const startKey=storageKey,startId=editing;
 try{if(typeof compressPhoto!=='function')throw Error('Photo editor unavailable');const src=await compressPhoto(file);if(startKey!==storageKey||editing!==startId)return;photo=src;dirty=true;photoRender();$('psPhotoStatus').textContent='Reference photo attached. Enter comparable prices separately.';}
 catch{message('Photo could not be opened. Try a JPG or PNG.');$('psPhotoStatus').textContent='Optional reference photo.';}
 finally{busy=false;$('psCamera').disabled=$('psLibrary').disabled=false;refresh();}
}
$('psCamera').addEventListener('change',choosePhoto);$('psLibrary').addEventListener('change',choosePhoto);$('psRemovePhoto').onclick=()=>{if(!busy){photo='';dirty=true;photoRender();$('psPhotoStatus').textContent='Optional reference photo.';}};
reset();
})();
