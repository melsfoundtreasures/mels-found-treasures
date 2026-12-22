(() => {
  const form = document.getElementById("itemForm");
  const panel = document.createElement("section");
  panel.id = "etsyListingPanel";
  panel.tabIndex = -1;
  panel.hidden = true;
  panel.innerHTML = `
    <h3>Etsy listing</h3>
    <p role="status" data-etsy="status"></p>
    <div data-etsy="link">
      <label>Etsy listing ID <input data-etsy="id" type="text" inputmode="numeric" maxlength="18"></label>
      <button class="secondary" type="button" data-etsy="attach">Link Etsy listing</button>
      <a href="https://www.etsy.com/your/shops/me/tools/listings" target="_blank" rel="noopener noreferrer">Open Etsy Shop Manager to create a draft</a>
    </div>
    <div data-etsy="manage" hidden>
      <p data-etsy="tags"></p>
      <dl data-etsy="listing-details"></dl><a data-etsy="listing-url" target="_blank" rel="noopener noreferrer">View listing on Etsy</a>
      <label>Add Etsy tags <input data-etsy="new-tags" type="text" maxlength="400" placeholder="vintage decor, ceramic vase"></label>
      <small>Separate tags with commas. Etsy allows up to 13 tags, 20 characters each.</small>
      <div class="action-row">
        <button class="secondary" type="button" data-etsy="save-tags">Add tags</button>
        <button class="secondary" type="button" data-etsy="publish">List</button>
        <button class="secondary" type="button" data-etsy="delist">Delist from Etsy</button>
      </div>
    </div>
    <button class="ghost" type="button" data-etsy="refresh">Refresh Etsy status</button>
  `;
  form.elements.notes.closest("label").before(panel);

  const field = name => panel.querySelector('[data-etsy="' + name + '"]');
  const status = field("status");
  let itemId, version = 0, listing, creationVersion = null;
  const labels = { active: "Listed", draft: "Draft", inactive: "Delisted", edit: "Delisted", sold_out: "Sold out", expired: "Expired" };

  async function requestEtsyListing(payload) {
    await ensureSession();
    const response = await fetch(SB_URL + "/functions/v1/etsy-oauth", {
      signal: AbortSignal.timeout(45000),
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || result.message || "Could not reach Etsy.");
    return result;
  }

  let statusCheckAt = 0;
  let syncingOrders = false;
  const syncStatus = document.createElement("span");
  syncStatus.setAttribute("role", "status");
  const reviewOrdersLink = document.createElement("button");
  reviewOrdersLink.type = "button";
  reviewOrdersLink.hidden = true;
  reviewOrdersLink.style.cssText = "padding:0;border:0;background:none;color:#75cfbc;text-decoration:underline;cursor:pointer;font:inherit";
  reviewOrdersLink.onclick = () => ordersButton.click();
  document.getElementById("sortSelect").after(syncStatus, reviewOrdersLink);
  async function syncEtsySales() {
    if (syncingOrders || saving || !session || !ready) return;
    syncingOrders = true;
    syncStatus.textContent = "Checking Etsy sales…";
    try {
      const result = await requestEtsyListing({ action: "etsy-sales-sync" });
      syncStatus.textContent = result.imported ? result.imported + " Etsy sale(s) imported." : "";
      reviewOrdersLink.hidden = !result.review;
      reviewOrdersLink.dataset.count = String(result.review || 0);
      reviewOrdersLink.textContent = result.review === 1 ? "1 Etsy order needs review" : result.review + " Etsy orders need review";
      if (result.imported || result.refreshed) await syncFromDrive();
      await processDelisting();
    } catch (error) {
      syncStatus.textContent = "Etsy sales sync needs attention. " + error.message;
    } finally {
      syncingOrders = false;
    }
  }
  document.getElementById("itemDialog").addEventListener("close", () => { void syncEtsySales(); });
  const refreshFees = document.createElement("button");
  refreshFees.type = "button";
  refreshFees.className = "secondary";
  refreshFees.textContent = "Refresh Etsy fees";
  document.getElementById("salesSummary").after(refreshFees);
  refreshFees.onclick = async () => {
    if (saving || syncingOrders) return toast("Wait for the current sync.");
    refreshFees.disabled = true;
    syncingOrders = true;
    try {
      const result = await requestEtsyListing({action: "etsy-sales-refresh"});
      await syncFromDrive();
      toast(result.refreshed ? "Etsy expenses refreshed. Open a sale to review its fees and missing postage." : "No pending Etsy expenses to refresh.");
    } catch (error) { toast(error.message); }
    finally { refreshFees.disabled = false; syncingOrders = false; }
  };
  const feeDetail = document.createElement("p");
  feeDetail.className = "muted";
  document.getElementById("saleProfitPreview").after(feeDetail);
  const priorEditSale = openEditSale;
  openEditSale = function(id) {
    priorEditSale(id);
    const row = rawSales.get(id);
    let metadata;
    try { metadata = JSON.parse(row?.notes || "{}").etsy_order_import_v1; } catch {}
    const expenses = metadata?.order?.expenses;
    feeDetail.textContent = "";
    if (!metadata) return;
    const parts = [];
    const processing = expenses?.paymentProcessingFee ?? metadata.order?.paymentFees;
    if (processing != null) parts.push("Payment processing fee: " + money(processing) + " (included in Platform fees)");
    for (const charge of expenses?.feeBreakdown || []) parts.push(charge.type.replace(/_/g, " ") + ": " + money(charge.amount));
    if (metadata.financialsPending) {
      if (!expenses?.feesComplete && metadata.order?.automaticFees !== false)
        parts.push(expenses?.feeReviewReason || "Etsy fees still need review.");
      if (expenses?.shippingCost == null && metadata.order?.automaticPostage !== false)
        parts.push("Actual postage is unavailable from Etsy. Enter your label cost.");
      parts.push("Saving confirms the displayed fees and postage for profit calculations.");
    }
    feeDetail.textContent = parts.join(" · ");
  };
  const priorOpenSale = openSale;
  openSale = function(...args) { feeDetail.textContent = ""; return priorOpenSale(...args); };
  let delisting = false;
  const delistStatus = document.createElement("span");
  delistStatus.setAttribute("role", "status");
  const retryDelist = document.createElement("button");
  retryDelist.type = "button";
  retryDelist.className = "secondary";
  retryDelist.textContent = "Retry Etsy delisting";
  retryDelist.hidden = true;
  document.getElementById("sortSelect").after(delistStatus, retryDelist);
  async function processDelisting() {
    if (delisting || !session) return;
    delisting = true;
    retryDelist.disabled = true;
    try {
      const result = await requestEtsyListing({ action: "listing-process-delist-jobs" });
      delistStatus.textContent = result.pending ? result.pending + " Etsy delisting(s) pending." : result.done ? "Etsy listings deactivated." : "";
      retryDelist.hidden = result.pending === 0;
    } catch (error) {
      delistStatus.textContent = "Etsy delisting needs attention. " + error.message;
      retryDelist.hidden = false;
    } finally {
      delisting = false;
      retryDelist.disabled = false;
    }
  }
  retryDelist.onclick = processDelisting;
  const previousCompleteImport = completeSavedImport;
  completeSavedImport = async function (...args) {
    await previousCompleteImport(...args);
    await processDelisting();
  };
  const originalRender = renderInventory;
  renderInventory = function () {
    originalRender();
    if (!session || !data.items.length || Date.now() - statusCheckAt < 60_000) return;
    statusCheckAt = Date.now();
    void syncEtsySales();
    void processDelisting();
    requestEtsyListing({ action: "listing-statuses" }).then(result => {
      const states = new Map(result.statuses.map(row => [row.inventoryId, row.listed]));
      for (const item of data.items) setInventoryEtsyStatus(item.id, states.get(item.id) ? "Listed" : "Not listed");
      if(document.getElementById("inventoryMarketplace")?.value!=="all")renderInventory();
    }).catch(() => {
      // Leave the last known status visible when the marketplace cannot be reached.
    });
  };
  renderInventory();

  function show(current) {
    listing = current;
    const photoButton=panel.querySelector("[data-upload-photos]");if(photoButton)photoButton.hidden=current?.state!=="draft"||creationVersion===version;
    const createButton=panel.querySelector("[data-create-draft]");if(createButton)createButton.hidden=Boolean(current);
    field("link").hidden = Boolean(current);
    field("manage").hidden = !current;
    if (!current) {
      status.textContent = "No Etsy listing linked. Link an existing listing or draft.";
      if (typeof setInventoryEtsyStatus === "function") setInventoryEtsyStatus(itemId, "Not listed");
      return;
    }
    if (typeof setInventoryEtsyStatus === "function") setInventoryEtsyStatus(itemId, current.state === "active" ? "Listed" : "Not listed");
    status.textContent = (labels[current.state] || "Review in Etsy") + " · " + current.title + " (#" + current.id + ")";
    field("tags").textContent = current.tags.length ? "Tags · " + current.tags.join(", ") : "No Etsy tags";
    const details=field("listing-details");details.replaceChildren();
    const date=value=>{if(!value)return 'Not supplied by Etsy';const d=new Date(typeof value==='number'?value*1000:value);return Number.isNaN(d.getTime())?'Not supplied by Etsy':d.toLocaleString();};
    for(const [label,value] of [['Listing status',labels[current.state]||current.state],['Listing ID',current.id],['Created',date(current.creation_timestamp??current.created_timestamp??current.createdAt)],['Last updated',date(current.updated_timestamp??current.last_modified_timestamp??current.updatedAt)],['Listed date',date(current.original_creation_timestamp??current.listedAt)]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value??'Not supplied by Etsy');details.append(dt,dd);
    }
    const link=field("listing-url");link.href='https://www.etsy.com/listing/'+encodeURIComponent(String(current.id)); 
    field("publish").hidden = creationVersion===version || !["draft", "inactive", "edit"].includes(current.state);
    field("delist").hidden = current.state !== "active";
  }

  async function run(action, payload = {}) {
    if (creationVersion === version) return;
    const currentVersion = version;
    const inventoryId = itemId;
    const controls = [...panel.querySelectorAll("button, input")];
    for (const control of controls) control.disabled = true;
    status.textContent = "Checking Etsy…";
    try {
      const result = await requestEtsyListing({ action, inventoryId, ...payload });
      if (currentVersion !== version) return;
      show(result.listing);
      if (action === "listing-tags") field("new-tags").value = "";
    } catch (error) {
      if (currentVersion === version) status.textContent = error.message;
    } finally {
      if (currentVersion === version) for (const control of controls) control.disabled = false;
    }
  }

  const createBox=document.createElement("div");
  createBox.innerHTML='<button type="button" class="secondary" data-create-options>Load Etsy categories and profiles</button> <button type="button" class="primary" data-create-draft>List</button> <button type="button" class="secondary" data-upload-photos hidden>Upload inventory photos to Etsy</button><p data-create-status role="status"></p>';
  panel.prepend(createBox);
  // Keep creation controls inside the Etsy tab when the marketplace panel is moved.
  const createStatus=createBox.querySelector("[data-create-status]");
  const val=name=>form.elements["etsy"+name]?.value||"";
  const optionsButton=createBox.querySelector("[data-create-options]");
  const draftButton=createBox.querySelector("[data-create-draft]");
  const photoButton=createBox.querySelector("[data-upload-photos]");
  async function uploadInventoryPhotos(id,currentVersion){
    const item=data.items.find(i=>i.id===id);
    if(!item)throw Error("Inventory item not found.");
    const stored=item.storagePhotos||[];
    const sources=stored.length?await Promise.all(stored.map(async photo=>{
      const signed=await request("/storage/v1/object/sign/"+PHOTO_BUCKET+"/"+photo.storage_path,{method:"POST",body:JSON.stringify({expiresIn:600})});
      return signedPhotoUrl(signed.signedURL||signed.signedUrl);
    })): [...new Set([...(item.photos||[]),item.photo].filter(Boolean))];
    let uploaded=0,failed=[];
    for(const source of sources.slice(0,20)){
      if(currentVersion!==version)return {cancelled:true,uploaded,failed};
      createStatus.textContent="Uploading photo "+(uploaded+failed.length+1)+" of "+Math.min(sources.length,20)+"…";
      try{
        let image=source;
        if(!/^data:image\/(jpeg|png|webp);base64,/.test(source)){
          const url=new URL(source);
          if(url.protocol!=="https:"||![new URL(SB_URL).hostname,"images.vendoo.co"].includes(url.hostname))throw Error("Unsupported photo host");
          const response=await fetch(url.href,{credentials:"omit",signal:AbortSignal.timeout(20000)});
          if(!response.ok)throw Error("Photo download failed");
          const blob=await response.blob();
          if(blob.size>9000000)throw Error("Photo exceeds 9 MB");
          image=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
        }
        await requestEtsyListing({action:"listing-upload-photo",inventoryId:id,image,rank:uploaded+1});uploaded++;
      }catch(e){failed.push(String(e.message||e));}
    }
    if(currentVersion!==version)return {cancelled:true,uploaded,failed};
    createStatus.textContent=uploaded+" photo(s) uploaded to Etsy."+(failed.length?" "+failed.length+" failed: "+failed[0]:"")+(sources.length?" Review the draft before publishing.":" No inventory photos found.");
    return {uploaded,failed,cancelled:false};
  }
  photoButton.onclick=async()=>{
    if(creationVersion===version||!itemId||listing?.state!=="draft")return;
    if(!confirm("Upload inventory photos to this Etsy draft? Existing Etsy photos may be duplicated."))return;
    photoButton.disabled=true;
    try{await uploadInventoryPhotos(itemId,version);}catch(e){createStatus.textContent=e.message;}finally{photoButton.disabled=false;}
  };
  const pull=document.createElement("button");pull.type="button";pull.className="secondary";pull.textContent="Pull photos from Etsy";field("manage").append(pull);
  const bulk=document.createElement("button");bulk.type="button";bulk.className="secondary";bulk.textContent="Import Etsy Photos";document.getElementById("sortSelect").after(bulk);
  let importingPhotos=false;
  async function pullPhotos(id,report){
    let count=0;
    for(let n=0;n<30;n++){
      const result=await requestEtsyListing({action:"listing-import-photos",inventoryId:id});
      count+=result.imported||0;report(count);
      if(!result.remaining)return count;
    }
    throw Error("Photo import needs another pass.");
  }
  pull.onclick=async()=>{
    if(importingPhotos||saving||!itemId||!listing)return;
    const id=itemId;importingPhotos=true;pull.disabled=true;
    try{const n=await pullPhotos(id,n=>createStatus.textContent=n+" photos imported…");createStatus.textContent=n+" new photos saved. Close the item and refresh Supabase to view them.";}
    catch(e){createStatus.textContent=e.message;}finally{importingPhotos=false;pull.disabled=false;}
  };
  bulk.onclick=async()=>{
    if(importingPhotos||saving||!ready||document.querySelector("dialog[open]"))return;
    if(!confirm("Copy photos from linked Etsy listings? Existing photos will be kept."))return;
    importingPhotos=true;bulk.disabled=true;let count=0,failed=0;
    try{const result=await requestEtsyListing({action:"listing-photo-import-candidates"});const ids=result.inventoryIds||[];
      for(let i=0;i<ids.length;i++){try{count+=await pullPhotos(ids[i],n=>bulk.textContent="Etsy "+(i+1)+"/"+ids.length+" · "+(count+n)+" photos");}catch(e){failed++;}}
      await syncFromDrive();toast(count+" Etsy photos imported. "+failed+" items need retry.");
    }catch(e){toast(e.message);}finally{bulk.textContent="Import Etsy Photos";bulk.disabled=false;importingPhotos=false;}
  };
  let shippingRequest;
  async function loadShippingProfiles(){
    const select=form.elements.etsyShippingProfile;
    if(!select||select.tagName!=="SELECT")return;
    if(shippingRequest)return shippingRequest;
    let hint=document.getElementById("etsyShippingProfileStatus");
    if(!hint){hint=document.createElement("small");hint.id="etsyShippingProfileStatus";hint.setAttribute("role","status");select.after(hint);}
    hint.textContent="Loading your Etsy shipping profiles…";
    shippingRequest=(async()=>{
      try{
        const result=await requestEtsyListing({action:"listing-shipping-profiles"});
        const saved=select.value;
        const rows=result.shipping||[];
        select.replaceChildren(new Option("Choose shipping profile",""));
        for(const row of rows.sort((a,b)=>a.title.localeCompare(b.title)))select.append(new Option(row.title,String(row.shipping_profile_id)));
        const match=rows.find(row=>String(row.shipping_profile_id)===saved)||rows.find(row=>row.title===saved);
        if(match)select.value=String(match.shipping_profile_id);
        else if(saved){const old=new Option("Unavailable profile: "+saved,saved);old.disabled=true;select.append(old);select.value=saved;}
        hint.textContent=rows.length?rows.length+" shipping profiles loaded from Etsy.":"No shipping profiles found in your Etsy shop.";
      }catch(e){hint.textContent=e.message+" Reopen the Etsy tab to retry.";}
      finally{shippingRequest=null;}
    })();
    return shippingRequest;
  }
  document.addEventListener("etsy-form-selected",()=>{void loadShippingProfiles();});
  let policyRequest;
  async function loadPolicyOptions(){
    const processing=form.elements.etsyProcessingProfile, returns=form.elements.etsyReturnPolicy;
    if(!processing||!returns||processing.tagName!=="SELECT"||returns.tagName!=="SELECT")return;
    if(policyRequest)return policyRequest;
    let hint=document.getElementById("etsyPolicyStatus");
    if(!hint){hint=document.createElement("small");hint.id="etsyPolicyStatus";hint.setAttribute("role","status");returns.after(hint);}
    hint.textContent="Loading Etsy processing and return policies…";
    policyRequest=(async()=>{
      try{
        const result=await requestEtsyListing({action:"listing-policy-options"});
        const fill=(select,rows,id,label,placeholder)=>{
          const saved=select.value;
          const options=rows.map(row=>({id:String(row[id]),label:label(row)})).filter(row=>/^\d+$/.test(row.id));
          select.replaceChildren(new Option(placeholder,""));
          for(const row of options)select.append(new Option(row.label,row.id));
          const match=options.find(row=>row.id===saved)||options.find(row=>row.label===saved);
          if(match)select.value=match.id;
          else if(saved){const old=new Option("Unavailable: "+saved,saved);old.disabled=true;select.append(old);select.value=saved;}
        };
        fill(processing,result.processing||[],"readiness_state_id",r=>{
          const state=r.readiness_state==="ready_to_ship"?"Ready to ship":r.readiness_state==="made_to_order"?"Made to order":r.readiness_state||"Processing";
          const min=r.min_processing_days??r.min_processing_time,max=r.max_processing_days??r.max_processing_time,unit=r.min_processing_days!=null?"days":r.processing_time_unit||"days";
          const duration=String(r.processing_days_display_label||"").trim()||(min!=null&&max!=null?min+(min===max?"":"–"+max)+" "+unit:"");
          return state+(duration?": "+duration:" (processing time unavailable)");
        },"Choose processing profile");
        fill(returns,result.returns||[],"return_policy_id",r=>r.title||r.name||((r.accepts_returns?"Accept returns":"No returns")+" / "+(r.accepts_exchanges?"Accept exchanges":"No exchanges")+(r.return_deadline!=null&&(r.accepts_returns||r.accepts_exchanges)?" / "+r.return_deadline+" days":"")),"Choose return and exchange policy");
        hint.textContent=(result.processing||[]).length+" processing profiles and "+(result.returns||[]).length+" return policies loaded from Etsy.";
      }catch(e){hint.textContent=e.message+" Reopen Etsy tab to retry.";}
      finally{policyRequest=null;}
    })();
    return policyRequest;
  }
  document.addEventListener("etsy-form-selected",()=>{void loadPolicyOptions();});
  let categoryRows=[];
  optionsButton.onclick=async()=>{
    optionsButton.disabled=true;
    createStatus.textContent="Loading Etsy categories and profiles…";
    try{
      const result=await requestEtsyListing({action:"listing-create-options"});
      const choices=(name,rows,id,label)=>{
        const input=form.elements["etsy"+name];if(!input)return;
        const list=document.createElement("datalist");list.id="etsy-options-"+name;document.getElementById(list.id)?.remove();
        for(const row of rows||[]){const o=document.createElement("option");o.value=String(row[id]);o.label=label(row);list.append(o);}
        input.setAttribute("list",list.id);input.after(list);
      };
      const nodes=[];
      const walk=(rows,chain=[],prefix="")=>{for(const row of rows||[]){const path=prefix+row.name;const ids=[...chain,String(row.id)];nodes.push({...row,path,ids});walk(row.children,ids,path+" > ");}};
      walk(result.taxonomy);categoryRows=nodes;
      const category=form.elements.etsyCategory,saved=category.value;
      category.replaceChildren(new Option("Choose category",""));
      for(const row of nodes)category.append(new Option(row.path,String(row.id)));
      category.value=nodes.find(row=>String(row.id)===saved||row.path===saved)?.id||"";
      category.style.display="none";
      document.getElementById("etsyCategoryLevels")?.remove();
      const levels=document.createElement("div");levels.id="etsyCategoryLevels";category.after(levels);
      function renderLevels(){
        levels.replaceChildren();
        const ids=nodes.find(row=>String(row.id)===category.value)?.ids||[];
        let rows=result.taxonomy||[];
        for(let depth=0;rows.length;depth++){
          const select=document.createElement("select");
          select.append(new Option(depth?"Choose subcategory":"Choose main category",""));
          for(const row of rows)select.append(new Option(row.name,String(row.id)));
          select.value=ids[depth]||"";
          select.onchange=()=>{category.value=select.value||ids[depth-1]||"";category.dispatchEvent(new Event("change",{bubbles:true}));};
          levels.append(select);
          const chosen=rows.find(row=>String(row.id)===select.value);
          if(!chosen)break;
          rows=chosen.children||[];
        }
      }
      renderLevels();category.onchange=renderLevels;
      await loadShippingProfiles();
      await loadPolicyOptions();
      createStatus.textContent="Choose your saved Etsy profiles and select a category.";
    }catch(e){createStatus.textContent=e.message;}finally{optionsButton.disabled=false;}
  };
  document.addEventListener("etsy-form-selected",()=>{if(!categoryRows.length&&!optionsButton.disabled)void optionsButton.onclick();else form.elements.etsyCategory?.onchange?.();});
  document.addEventListener("etsy-form-selected",()=>{if(!categoryRows.length&&!optionsButton.disabled)void optionsButton.onclick();});
  // Etsy rejects titles with more than three words beginning with two uppercase letters.
  // Preserve model numbers and short acronyms first; change only excess capitalization.
  function suggestEtsyTitle(title) {
    const matches=[...title.matchAll(/(^|[^\p{L}\p{N}])(\p{Lu}{2}[\p{L}\p{N}]*)/gu)];
    if(matches.length<=3)return title;
    const ranked=matches.map((m,i)=>({i,score:(/\p{N}/u.test(m[2])||/^[-/.]\d/.test(title.slice(m.index+m[0].length)))?3:([...m[2]].length<=4?2:0)}))
      .sort((a,b)=>b.score-a.score||a.i-b.i);
    const keep=new Set(ranked.slice(0,3).map(x=>x.i));
    let i=0;
    return title.replace(/(^|[^\p{L}\p{N}])(\p{Lu}{2}[\p{L}\p{N}]*)/gu,(whole,prefix,word)=>{
      if(keep.has(i++))return whole;
      const chars=[...word];
      return prefix+chars[0]+(word===word.toUpperCase()?chars.slice(1).join("").toLowerCase():chars[1].toLowerCase()+chars.slice(2).join(""));
    });
  }
  draftButton.onclick=async()=>{
    if(creationVersion===version)return;
    if(!itemId||!data.items.some(i=>i.id===itemId)){createStatus.textContent="Save Item first, then reopen it.";return;}
    if(listing){createStatus.textContent="This item already has a linked Etsy listing.";return;}
    createStatus.textContent="Checking required listing fields…";
    draftButton.disabled=true;const id=itemId, currentVersion=version;
    creationVersion=currentVersion;
    const stateControl=form.elements.etsyListingState;
    const desiredState=val("ListingState");
    const publishNow=desiredState==="Live Listing";
    if(stateControl)stateControl.disabled=true;
    let created=false;
    try{
      const made={"I did":"i_did","A member of my shop":"collective","Another company or person":"someone_else"}[val("WhoMade")];
      const year=val("WhenMade");const years={"Made to order":"made_to_order","2020s":"2020_2026","2010s":"2010_2019","2000s":"2000_2009","1990s (Vintage)":"1990s","1980s (Vintage)":"1980s","1970s (Vintage)":"1970s","1960s (Vintage)":"1960s","1950s (Vintage)":"1950s","1940s (Vintage)":"1940s","1930s (Vintage)":"1930s","1920s (Vintage)":"1920s","Before 1920":"before_1920"};
      const draft={title:val("Title"),description:val("Description"),price:val("Price"),quantity:val("Quantity"),who_made:made,when_made:years[year],taxonomy_id:String(categoryRows.find(r=>r.path===val("Category")||String(r.id)===val("Category"))?.id||val("Category")),shipping_profile_id:val("ShippingProfile"),return_policy_id:val("ReturnPolicy"),readiness_state_id:val("ProcessingProfile"),type:val("ListingType")==="Physical Item"?"physical":"download",is_supply:String(val("WhatIs")==="A supply or tool to make things"),should_auto_renew:String(val("Renewal")==="Automatic"),tags:val("DraftTags"),materials:val("Materials"),is_personalizable:String(val("Personalization")==="On"),personalization_instructions:val("PersonalizationInstructions"),item_length:val("LengthIn"),item_width:val("WidthIn"),item_height:val("HeightIn"),item_dimensions_unit:"in"};
      const weight=Number(val("WeightLb"))*16+Number(val("WeightOz"));if(weight>0){draft.item_weight=String(weight);draft.item_weight_unit="oz";}
      const missing=[];
      if(!made)missing.push("Who made it?");
      if(!years[year])missing.push("When was it made?");
      if(!val("WhatIs"))missing.push("What is it?");
      if(!/^\d+$/.test(draft.taxonomy_id))missing.push("Category (load Etsy categories and choose a matching category)");
      if(!/^\d+$/.test(draft.shipping_profile_id)||form.elements.etsyShippingProfile.selectedOptions?.[0]?.disabled)missing.push("Shipping profile");
      if(!draft.title.trim())missing.push("Title");
      if(!draft.description.trim())missing.push("Description");
      if(!(Number(draft.price)>0))missing.push("Price");
      if(!["Draft","Live Listing"].includes(desiredState))missing.push("Desired listing state");
      if(missing.length){createStatus.textContent="Complete these fields: "+missing.join("; ");return;}
      const suggestedTitle=suggestEtsyTitle(draft.title);
      if(suggestedTitle!==draft.title){
        if(!confirm("Etsy allows only three words starting with consecutive capital letters. Use this capitalization for Etsy only?\n\n"+suggestedTitle+"\n\nYour inventory and eBay titles will stay unchanged.")){
          createStatus.textContent="Listing cancelled. Edit the shared title or accept the Etsy-only capitalization suggestion.";return;
        }
        draft.title=suggestedTitle;
      }
      if(publishNow&&!confirm("Create and publish “"+draft.title+"” on Etsy? The listing will be live after its photos upload. Etsy listing fees may apply.")){
        createStatus.textContent="Listing creation cancelled.";return;
      }
      if(currentVersion!==version||itemId!==id)return;
      createStatus.textContent="Creating unpublished Etsy draft…";
      const result=await requestEtsyListing({action:"listing-create-draft",inventoryId:id,draft});
      if(currentVersion!==version)return;
      if(!result.listing?.id||result.listing.state!=="draft")throw Error("Etsy did not confirm the new draft.");
      created=true;
      show(result.listing);createStatus.textContent="Etsy draft created. Uploading available inventory photos…";
      const photos=await uploadInventoryPhotos(id,currentVersion);
      if(currentVersion!==version||itemId!==id||photos?.cancelled)return;
      if(!publishNow)return;
      if(!photos?.uploaded||photos.failed.length){
        createStatus.textContent="The listing was created as a draft but not published: "+(!photos?.uploaded?"no photos were uploaded.":photos.failed.length+" photo(s) failed to upload. The draft has "+photos.uploaded+" uploaded photo(s).")+" Review the draft and finish the photos before publishing.";return;
      }
      if(!document.getElementById("itemDialog")?.open){
        createStatus.textContent="Draft saved. Reopen this item to publish it.";return;
      }
      createStatus.textContent="Photos uploaded. Publishing listing on Etsy…";
      const live=await requestEtsyListing({action:"listing-publish",inventoryId:id});
      if(currentVersion!==version)return;
      if(!live.listing||String(live.listing.id)!==String(result.listing.id)||live.listing.state!=="active")throw Error("Etsy did not confirm the listing is live.");
      show(live.listing);createStatus.textContent="Listing is live on Etsy. "+photos.uploaded+" photo(s) uploaded.";
    }catch(e){
      if(currentVersion===version&&!created&&/all_caps|sequential capital letters/i.test(String(e.message||e))){createStatus.textContent="Etsy rejected this title because too many words begin with two uppercase letters. Edit the title and try again, or accept the suggested capitalization when prompted.";return;}
      if(currentVersion===version)createStatus.textContent=(created?"Etsy draft created. Publishing or photo upload could not be confirmed: ":"")+(e.message||String(e))+" Check Etsy Shop Manager before retrying.";
    }finally{
      if(creationVersion===currentVersion)creationVersion=null;
      if(currentVersion===version){draftButton.disabled=false;if(stateControl)stateControl.disabled=false;if(listing)show(listing);}
      else if(creationVersion!==version&&stateControl)stateControl.disabled=false;
    }
  };
  field("refresh").onclick = () => run("listing-view");
  field("attach").onclick = () => run("listing-link", { listingId: field("id").value.trim() });
  field("save-tags").onclick = () => run("listing-tags", { tags: field("new-tags").value });
  field("publish").onclick = () => {
    if (creationVersion!==version && listing && confirm("Publish “" + listing.title + "” on Etsy? Etsy listing fees may apply.")) run("listing-publish");
  };
  field("delist").onclick = () => {
    if (listing && confirm("Deactivate “" + listing.title + "” on Etsy? You can relist it later.")) run("listing-delist");
  };
  panel.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
  });

  const openInventoryItem = openItem;
  openItem = async function (id = null) {
    const opened = ++version;
    createStatus.textContent="";
    itemId = id;
    panel.hidden = true;
    field("link").hidden = true;
    field("manage").hidden = true;
    field("id").value = "";
    field("new-tags").value = "";
    listing = null;
    await openInventoryItem(id);
    if (opened !== version || !id || !data.items.some(item => item.id === id)) return;
    panel.hidden = false;
    void run("listing-view");
  };

  const find = document.createElement("button");
  find.type = "button";
  find.className = "secondary";
  find.textContent = "Find Etsy matches";
  document.getElementById("sortSelect").after(find);
  const review = document.createElement("dialog");
  review.innerHTML = `
    <div class="modal">
      <h2>Match Etsy listings</h2>
      <p>Review the unique title matches below. Uncheck any pair you don’t want to link.</p>
      <p role="status" data-match-status></p>
      <div data-match-rows style="display:grid;gap:10px;max-height:50vh;overflow:auto"></div>
      <div class="modal-actions">
        <button class="secondary" type="button" data-match-close>Close</button>
        <button class="primary" type="button" data-match-save disabled>Link selected</button>
      </div>
    </div>`;
  document.body.append(review);
  const message = review.querySelector("[data-match-status]");
  const rows = review.querySelector("[data-match-rows]");
  const save = review.querySelector("[data-match-save]");
  const close = review.querySelector("[data-match-close]");
  close.onclick = () => review.close();
  review.addEventListener("cancel", event => { if (close.disabled) event.preventDefault(); });
  rows.addEventListener("change", () => { save.disabled = !rows.querySelector("input:checked"); });

  find.onclick = async () => {
    if (saving) return toast("Wait for the current save.");
    rows.replaceChildren();
    save.disabled = true;
    close.disabled = true;
    message.textContent = "Checking your Etsy shop and inventory…";
    review.showModal();
    try {
      const result = await requestEtsyListing({ action: "listing-match-preview" });
      for (const match of result.matches) {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.value = match.inventoryId + ":" + match.listingId;
        const summary = document.createElement("span");
        summary.textContent = match.itemTitle + " → " + match.etsyTitle + " (" + (labels[match.state] || match.state) + ", #" + match.listingId + ")";
        label.style.cssText = "display:flex;align-items:start;gap:8px";
        checkbox.style.width = "auto";
        label.append(checkbox, summary);
        rows.append(label);
      }
      message.textContent = "Found " + result.matches.length + " new matches across " + result.scanned + " Etsy listings. Already linked and ambiguous titles were skipped.";
      save.disabled = result.matches.length === 0;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      close.disabled = false;
    }
  };

  save.onclick = async () => {
    const matches = [...rows.querySelectorAll("input:checked")].map(input => input.value);
    save.disabled = true;
    close.disabled = true;
    for (const input of rows.querySelectorAll("input")) input.disabled = true;
    message.textContent = "Saving the selected links…";
    try {
      const result = await requestEtsyListing({ action: "listing-match-save", matches });
      for (const match of result.matches) setInventoryEtsyStatus(match.inventoryId, match.state === "active" ? "Listed" : "Not listed");
      rows.replaceChildren();
      message.textContent = "Linked " + result.linked + " Etsy listings.";
    } catch (error) {
      message.textContent = error.message;
      for (const input of rows.querySelectorAll("input")) input.disabled = false;
      save.disabled = false;
    } finally {
      close.disabled = false;
    }
  };

  const ordersButton = document.createElement("button");
  ordersButton.type = "button";
  ordersButton.className = "secondary";
  ordersButton.textContent = "Import Etsy sales";
  find.after(ordersButton);
  const orders = document.createElement("dialog");
  orders.className = "modal";
  orders.innerHTML = '<div style="padding:24px"><h2>Review Etsy sales</h2><p>Choose the matching inventory item and import the sale. Reseller retrieves available Etsy expenses. You can review missing amounts in Sales.</p><p data-orders-status role="status"></p><div data-orders-rows style="display:grid;gap:20px;max-height:65vh;overflow:auto"></div><button data-orders-close class="secondary" type="button">Close</button></div>';
  document.body.append(orders);
  const ordersStatus = orders.querySelector("[data-orders-status]");
  const ordersRows = orders.querySelector("[data-orders-rows]");
  const ordersClose = orders.querySelector("[data-orders-close]");
  let importingOrder = false;
  ordersClose.onclick = () => { if (!importingOrder) orders.close(); };
  orders.addEventListener("cancel", event => { if (importingOrder) event.preventDefault(); });

  function renderOrder(order, items) {
    const card = document.createElement("form");
    card.style.cssText = "padding:16px;border:1px solid #536171;border-radius:8px";
    const title = document.createElement("h3");
    title.textContent = order.title || "Etsy order";
    card.append(title);
    const reference = document.createElement("p");
    reference.textContent = "Order #" + order.receiptId + (order.saleDate ? " · " + order.saleDate : "");
    card.append(reference);
    if (order.blocked) {
      const explanation = document.createElement("p");
      explanation.textContent = order.blocked;
      card.append(explanation);
      return card;
    }
    const detail = document.createElement("p");
    detail.textContent = order.quantity + " unit(s) · Product revenue " + money(order.salePrice) + " · Buyer shipping " + money(order.shippingCharged);
    const selectLabel = document.createElement("label");
    selectLabel.textContent = "Inventory item";
    const select = document.createElement("select");
    select.required = true;
    const searchLabel = document.createElement("label");
    searchLabel.textContent = "Search inventory";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Type an item name or SKU…";
    search.autocomplete = "off";
    searchLabel.append(search);
    const searchStatus = document.createElement("small");
    searchStatus.setAttribute("role", "status");
    const availableItems = items.filter(item => item.status !== "Sold" &&
      item.quantity_remaining !== null && item.quantity_remaining >= order.quantity);
    function filterInventory() {
      const selected = select.value || order.inventoryId || "";
      const query = search.value.trim().toLocaleLowerCase();
      const matches = availableItems.filter(item => [item.title, item.sku].join(" ").toLocaleLowerCase().includes(query));
      select.replaceChildren(new Option("Choose existing item", ""), new Option("Create sold item from this Etsy order", "new"));
      const selectedItem = availableItems.find(item => item.id === selected);
      if (selectedItem && !matches.some(item => item.id === selected)) matches.unshift(selectedItem);
      for (const item of matches) {
        select.append(new Option(item.title + (item.sku ? " · SKU " + item.sku : ""), item.id));
      }
      select.value = selected;
      searchStatus.textContent = matches.length + " inventory item(s) shown" + (selectedItem && query ? " · current selection kept" : "");
    }
    search.addEventListener("input", filterInventory);
    search.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
    filterInventory();
    selectLabel.append(select);
    card.append(detail, searchLabel, searchStatus, selectLabel);
    const expenseDetails = document.createElement("details");
    const expenseSummary = document.createElement("summary");
    expenseSummary.textContent = "Review expenses and purchase cost (optional)";
    const expenseStatus = document.createElement("p");
    expenseStatus.setAttribute("role", "status");
    expenseDetails.append(expenseSummary, expenseStatus);
    card.append(expenseDetails);
    const inputs = {};
    for (const [key, label] of [
      ["shippingCost", "Actual postage ($)"], ["fees", "Etsy fees ($)"],
      ["otherCosts", "Other costs ($)"], ["costOfGoods", "Purchase cost for units sold ($)"],
    ]) {
      const fieldLabel = document.createElement("label");
      fieldLabel.textContent = label;
      const input = document.createElement("input");
      input.type = "number";
      input.min = "0";
      input.step = "0.01";
      input.placeholder = "Optional";
      fieldLabel.append(input);
      expenseDetails.append(fieldLabel);
      inputs[key] = input;
    }
    let expensesRequested = false;
    async function loadExpenses() {
      if (expensesRequested) return;
      expensesRequested = true;
      expenseStatus.textContent = "Checking Etsy for payment fees and postage…";
      try {
        const expenses = await requestEtsyListing({
          action: "etsy-sales-expenses", receiptId: order.receiptId, transactionId: order.transactionId,
        });
        for (const key of ["fees", "shippingCost"]) {
          if (key === "fees" && !expenses.feesComplete) continue;
          if (expenses[key] != null && inputs[key].value === "") inputs[key].value = expenses[key].toFixed(2);
        }
        expenseStatus.textContent = [expenses.paymentProcessingFee != null
          ? "Payment processing: " + money(expenses.paymentProcessingFee) + "." : "",
          expenses.feesComplete ? "Available order fees loaded, including processing."
            : expenses.feeReviewReason || "Etsy fees need review.",
          expenses.shippingCost != null ? "Label postage loaded." : "Enter actual postage if Etsy hasn’t provided it."].filter(Boolean).join(" ");
      } catch {
        expensesRequested = false;
        expenseStatus.textContent = "Expenses are unavailable right now. You can import the sale and review them later.";
      }
    }
    select.addEventListener("change", () => { if (select.value) void loadExpenses(); });
    expenseDetails.addEventListener("toggle", () => { if (expenseDetails.open) void loadExpenses(); });
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "primary";
    submit.textContent = "Import sale & update stock";
    if (!order.inventoryId) message.textContent = order.reviewReason || "No automatic match. Search and choose an existing item or create it from this Etsy order.";
    card.append(message, submit);
    card.onsubmit = async event => {
      event.preventDefault();
      if (importingOrder || saving) {
        message.textContent = "Another sale is saving. Try again when it finishes.";
        return;
      }
      importingOrder = true;
      ordersClose.disabled = true;
      submit.disabled = true;
      message.textContent = "Recording the Etsy sale…";
      try {
        const inventoryId = select.value;
        const result = await requestEtsyListing({
          action: "etsy-sales-save", receiptId: order.receiptId, transactionId: order.transactionId,
          inventoryId, expectedInventory: rawItems.get(inventoryId),
          ...Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value === "" ? null : Number(input.value)])),
        });
        message.textContent = result.imported ? "Sale imported." : "This Etsy order was already imported.";
        for (const input of card.querySelectorAll("input, select")) input.disabled = true;
        await syncFromDrive();
        await processDelisting();
        const remaining = Math.max(0, Number(reviewOrdersLink.dataset.count || 0) - 1);
        reviewOrdersLink.dataset.count = String(remaining);
        reviewOrdersLink.hidden = remaining === 0;
        reviewOrdersLink.textContent = remaining === 1 ? "1 Etsy order needs review" : remaining + " Etsy orders need review";
      } catch (error) {
        message.textContent = error.message;
        submit.disabled = false;
      } finally {
        importingOrder = false;
        ordersClose.disabled = false;
      }
    };
    return card;
  }
  ordersButton.onclick = async () => {
    if (saving) return toast("Wait for the current save.");
    ordersRows.replaceChildren();
    ordersStatus.textContent = "Loading paid Etsy orders…";
    orders.showModal();
    try {
      await syncFromDrive();
      const result = await requestEtsyListing({ action: "etsy-sales-preview" });
      for (const order of result.rows) ordersRows.append(renderOrder(order, result.items));
      ordersStatus.textContent = result.rows.length ? "Showing orders from the latest 100 paid orders." : "No new eligible Etsy sales found in the latest 100 paid orders.";
      if (result.hasMore) ordersStatus.textContent += " Older orders are outside this review.";
    } catch (error) {
      ordersStatus.textContent = error.message;
    }
  };
})();
