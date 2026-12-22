/* Inventory photo editing. Saved cloud photos use copy-on-write; original files are retained. */
(()=>{
 'use strict';
 const preview=document.getElementById('photoPreview');
 if(!preview)return;
 const make=(tag,text,cls)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;};
 const button=(label,fn,cls='secondary')=>{const b=make('button',label,cls);b.type='button';b.onclick=fn;return b;};
 let busy=false;
 const style=make('style');
 style.textContent=`
 #photoPreview .inventory-photo-edit{position:absolute;bottom:6px;left:6px;padding:6px 10px;min-height:32px;font-size:.8rem;border-radius:8px;background:#162436;color:#fff;border:1px solid #90a3bb;z-index:2;box-shadow:0 2px 8px #0005}
 #photoPreview .photo-tile{position:relative}
 #photoPreview .inventory-photo-edit:disabled{opacity:.55}
 #inventoryPhotoEditor{width:min(700px,calc(100% - 18px));max-width:100%;max-height:94vh;max-height:94dvh;overflow:auto;padding:16px;border-radius:16px;border:1px solid var(--line,#64748b);background:var(--panel,#111827);color:var(--text,#fff);box-sizing:border-box}
 #inventoryPhotoEditor h2{margin:0;font-size:1.15rem}
 #inventoryPhotoEditor .ipe-toolbar{display:flex;flex-wrap:wrap;gap:7px;margin:10px 0}
 #inventoryPhotoEditor .ipe-toolbar button{min-height:40px;padding:7px 11px}
 #inventoryPhotoEditor .ipe-canvas{display:block;max-width:100%;max-height:40vh;max-height:40dvh;width:auto;height:auto;margin:0 auto;touch-action:none;cursor:crosshair;border-radius:5px;background:#000}
 #inventoryPhotoEditor .ipe-slider{display:grid;grid-template-columns:100px 1fr 42px;gap:8px;align-items:center;margin:8px 0;font-size:.88rem}
 #inventoryPhotoEditor .ipe-slider input{width:100%;min-width:0;margin:0;padding:0}
 #inventoryPhotoEditor .ipe-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:12px}
 #inventoryPhotoEditor .ipe-actions button{min-height:44px}
 #inventoryPhotoEditor p{font-size:.86rem;margin:8px 0}
 `;
 document.head.append(style);
 const safePath=path=>String(path).split('/').map(encodeURIComponent).join('/');
 async function sourceFor(row,src){
  if(row){
   await ensureSession();
   const resp=await fetch(SB_URL+'/storage/v1/object/authenticated/'+PHOTO_BUCKET+'/'+safePath(row.storage_path),{headers:{apikey:SB_KEY,Authorization:'Bearer '+session.access_token},signal:AbortSignal.timeout(20000)});
   if(!resp.ok)throw Error('Could not download the original inventory photo.');
   return await resp.blob();
  }
  const resp=await fetch(src,{credentials:'omit',signal:AbortSignal.timeout(20000)});
  if(!resp.ok)throw Error('Could not download this photo.');
  return await resp.blob();
 }
 function decode(blob){return new Promise((resolve,reject)=>{const u=URL.createObjectURL(blob),im=new Image();im.onload=()=>{URL.revokeObjectURL(u);resolve(im);};im.onerror=()=>{URL.revokeObjectURL(u);reject(Error('Could not open this image.'));};im.src=u;});}
 function toBlob(canvas,quality){return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Could not create edited photo.')),'image/jpeg',quality));}
 function asDataURL(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(Error('Could not read edited photo.'));r.readAsDataURL(blob);});}
 async function editor(blob,isSaved){
  const im=await decode(blob),original=make('canvas'),limit=isSaved?2400:1600;
  const scale=Math.min(1,limit/Math.max(im.naturalWidth,im.naturalHeight));
  original.width=Math.max(1,Math.round(im.naturalWidth*scale));original.height=Math.max(1,Math.round(im.naturalHeight*scale));
  const base=original.getContext('2d');base.fillStyle='#fff';base.fillRect(0,0,original.width,original.height);base.drawImage(im,0,0,original.width,original.height);
  return new Promise(resolve=>{
   const d=make('dialog');d.id='inventoryPhotoEditor';
   d.append(make('h2','Edit inventory photo'),make('p','Drag over the image to select any crop. Rotate or adjust the photo as needed.'));
   const canvas=make('canvas',null,'ipe-canvas'),clean=make('canvas'),toolsbar=make('div',null,'ipe-toolbar');
   canvas.setAttribute('aria-label','Photo crop preview');d.append(canvas,toolsbar);
   let rotate=0,flipped=false,crop=null,start=null,pointer=null,result=null,settled=false;
   const slider=(label,min,max,initial)=>{const wrap=make('label',null,'ipe-slider'),name=make('span',label),range=make('input'),value=make('span',initial+'%');range.type='range';range.min=min;range.max=max;range.value=initial;range.setAttribute('aria-label',label);range.oninput=()=>{value.textContent=range.value+'%';draw();};wrap.append(name,range,value);d.append(wrap);return {range,value};};
   const brightness=slider('Brightness',50,150,100),contrast=slider('Contrast',50,150,100),sat=slider('Saturation',0,160,100);
   function draw(){
    const sideways=rotate%180!==0;clean.width=sideways?original.height:original.width;clean.height=sideways?original.width:original.height;
    const ctx=clean.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,clean.width,clean.height);
    ctx.translate(clean.width/2,clean.height/2);ctx.scale(flipped?-1:1,1);ctx.rotate(rotate*Math.PI/180);
    ctx.filter='brightness('+brightness.range.value+'%) contrast('+contrast.range.value+'%) saturate('+sat.range.value+'%)';
    ctx.drawImage(original,-original.width/2,-original.height/2);
    canvas.width=clean.width;canvas.height=clean.height;paint();
   }
   function paint(){const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(clean,0,0);if(crop){const {x,y,w,h}=crop;ctx.fillStyle='rgba(0,0,0,.50)';ctx.fillRect(0,0,canvas.width,y);ctx.fillRect(0,y,x,h);ctx.fillRect(x+w,y,canvas.width-x-w,h);ctx.fillRect(0,y+h,canvas.width,canvas.height-y-h);ctx.strokeStyle='#fff';ctx.lineWidth=Math.max(2,canvas.width/250);ctx.strokeRect(x,y,w,h);}}
   function point(e){const b=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(canvas.width,(e.clientX-b.left)*canvas.width/b.width)),y:Math.max(0,Math.min(canvas.height,(e.clientY-b.top)*canvas.height/b.height))};}
   canvas.onpointerdown=e=>{if(pointer!==null||(e.pointerType==='mouse'&&e.button!==0))return;e.preventDefault();pointer=e.pointerId;start=point(e);crop=null;canvas.setPointerCapture(e.pointerId);paint();};
   canvas.onpointermove=e=>{if(e.pointerId!==pointer)return;const p=point(e);crop={x:Math.round(Math.min(p.x,start.x)),y:Math.round(Math.min(p.y,start.y)),w:Math.round(Math.abs(p.x-start.x)),h:Math.round(Math.abs(p.y-start.y))};paint();};
   canvas.onpointerup=canvas.onpointercancel=e=>{if(e.pointerId!==pointer)return;pointer=null;if(crop&&(crop.w<5||crop.h<5))crop=null;paint();};
   toolsbar.append(button('Rotate left',()=>{rotate=(rotate+270)%360;crop=null;draw();}),button('Rotate right',()=>{rotate=(rotate+90)%360;crop=null;draw();}),button('Flip',()=>{flipped=!flipped;crop=null;draw();}),button('Clear crop',()=>{crop=null;paint();}),button('Reset',()=>{rotate=0;flipped=false;crop=null;for(const slider of [brightness,contrast,sat]){slider.range.value=100;slider.value.textContent='100%';}draw();}));
   const note=make('p',isSaved?'Saving updates this inventory photo immediately. The original file is retained.':'Your changes will be saved when you save the item.','muted');d.append(note);
   const status=make('p');status.setAttribute('role','status');d.append(status);
   const actions=make('div',null,'ipe-actions'),cancel=button('Cancel',()=>d.close());let savingEdit=false;
   const saveBtn=button('Save photo edit',async()=>{
    if(savingEdit)return;savingEdit=true;saveBtn.disabled=cancel.disabled=true;status.textContent='Preparing photo…';
    try{
     const r=crop||{x:0,y:0,w:clean.width,h:clean.height};
     if(r.w<16||r.h<16)throw Error('Choose a larger crop area.');
     const out=make('canvas');out.width=r.w;out.height=r.h;out.getContext('2d').drawImage(clean,r.x,r.y,r.w,r.h,0,0,r.w,r.h);
     result=await toBlob(out,.92);if(result.size>4*1024*1024)result=await toBlob(out,.8);
     if(result.size>6*1024*1024)throw Error('Photo is too large; crop it slightly.');
     d.close();
    }catch(e){status.textContent=e.message;saveBtn.disabled=cancel.disabled=false;savingEdit=false;}
   },'primary');
   actions.append(cancel,saveBtn);d.append(actions);
   d.addEventListener('cancel',e=>{if(savingEdit)e.preventDefault();});
   d.addEventListener('close',()=>{if(!settled){settled=true;d.remove();resolve(result);}},{once:true});
   document.body.append(d);draw();d.showModal();
  });
 }
 async function saveStored(row,itemId,blob){
  if(!ready||saving||editingId!==itemId||!document.getElementById('itemDialog').open)throw Error('Reopen this inventory item and try again.');
  const digest=await hashBytes(await blob.arrayBuffer());
  const path=TARGET_USER+'/'+itemId+'/edit-'+row.id+'-'+digest.slice(0,32)+'.jpg';
  if(path===row.storage_path)return;
  await ensureSession();
  const headers={apikey:SB_KEY,Authorization:'Bearer '+session.access_token};
  const object=SB_URL+'/storage/v1/object/'+PHOTO_BUCKET+'/'+safePath(path);
  const upload=await fetch(object,{method:'POST',headers:{...headers,'Content-Type':'image/jpeg','x-upsert':'false'},body:blob,signal:AbortSignal.timeout(25000)});
  // Confirm the stored bytes even after a retry; do not overwrite existing files.
  const check=await fetch(SB_URL+'/storage/v1/object/authenticated/'+PHOTO_BUCKET+'/'+safePath(path),{headers,signal:AbortSignal.timeout(20000)});
  if(!check.ok||await hashBytes(await check.arrayBuffer())!==digest)throw Error(upload.ok?'Could not verify the edited photo.':'Could not upload the edited photo.');
  const query='id=eq.'+encodeURIComponent(row.id)+'&user_id=eq.'+encodeURIComponent(TARGET_USER)+'&inventory_id=eq.'+encodeURIComponent(itemId)+'&storage_path=eq.'+encodeURIComponent(row.storage_path);
  const updated=await request('/rest/v1/item_photos?'+query,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({storage_path:path})});
  if(!Array.isArray(updated)||updated.length!==1||updated[0].storage_path!==path)throw Error('Photo changed elsewhere. Reopen the item before trying again.');
  const uri=await asDataURL(blob),item=data.items.find(x=>x.id===itemId);
  // Keep the item draft and the baseline consistent; only the photo row changed.
  for(const target of [item,baseline.items.find(x=>x.id===itemId)]){
   const p=target?.storagePhotos?.find(x=>x.id===row.id);
   if(p)Object.assign(p,updated[0],{url:uri});
  }
  if(item&&typeof cacheOpenedItemThumbnail==='function')void cacheOpenedItemThumbnail(item);
  if(typeof render==='function')render();
 }
 async function edit(row,index,src){
  if(busy||saving||(typeof photoSelectionBusy!=='undefined'&&photoSelectionBusy))return;
  const itemId=editingId,draft=workingPhotos,current=row||draft[index],submit=document.querySelector('#itemForm button[type=submit]');
  const submitWasDisabled=submit?.disabled;busy=true;if(submit)submit.disabled=true;renderPhotoPreview();
  try{
   const blob=await sourceFor(row,src);
   const edited=await editor(blob,!!row);
   if(!edited)return;
   if(editingId!==itemId||draft!==workingPhotos||!document.getElementById('itemDialog').open)throw Error('Inventory item changed. Reopen it to edit.');
   if(row){const old=storedItemPhotos().find(p=>p.id===row.id);if(!old||old.storage_path!==row.storage_path)throw Error('Photo changed. Reopen this item.');await saveStored(row,itemId,edited);toast('Inventory photo saved');}
   else{if(draft[index]!==current)throw Error('Photo changed. Try again.');const uri=await asDataURL(edited);draft[index]={id:null,data:uri,thumb:''};toast('Photo edited. Save the item to keep changes.');}
  }catch(e){alert('Photo edit: '+e.message);}
  finally{busy=false;if(submit)submit.disabled=!!submitWasDisabled;renderPhotoPreview();}
 }
 // Use the original preview renderer to preserve the current photo count and remove behavior.
 const previous=renderPhotoPreview;
 renderPhotoPreview=function(){
  previous();
  const tiles=[...preview.querySelectorAll('.photo-tile')],saved=storedItemPhotos().filter(p=>p.url);
  const targets=saved.map(row=>({row,src:row.url})).concat(workingPhotos.map((p,index)=>({index,src:photoSrc(p)})));
  tiles.forEach((tile,i)=>{const target=targets[i];if(!target)return;const e=button('Edit',()=>void edit(target.row,target.index,target.src),'inventory-photo-edit');e.setAttribute('aria-label','Edit photo '+(i+1));e.disabled=busy||saving;tile.append(e);if(busy){const del=tile.querySelector('.photo-remove');if(del)del.disabled=true;}});
 };
 renderPhotoPreview();
})();
