'use strict';
(() => {
  const { $, icon, escape:esc, prettyUs, read, toast, dialog, download } = UI;
  const sides = ['before','after'];
  const title = {before:'Before',after:'After'};
  $('logPanes').innerHTML=sides.map(key => `<section class="logInput pane">
    <div class="subhead"><h2><label for="${key}">${title[key]}</label></h2>
    <span class="logSource" id="${key}Label"></span>
    <button class="quiet" id="${key}Clear" aria-label="Clear ${key}">Clear</button>
    <button class="outline" id="${key}Load" aria-label="Open ${key} log">${icon('open')}Open</button></div>
    <input type="file" id="${key}File" aria-label="${title[key]} log file" hidden>
    <textarea id="${key}" class="logText" rows="5" spellcheck="false" wrap="off" autocapitalize="off" placeholder="TIMESTAMP: (Startup) at 0.210305 seconds"></textarea>
    </section>`).join('');
  let sample=false, comparison, dirty=false, pending=0;
  const req={before:0,after:0};
  function put(key,text,label) {
    $(key).value=text;
    $(key+'Label').textContent=label;
    $(key+'Label').title=label;
  }
  function loadExample() {
    for (const key of sides) {
      req[key]++;
      put(key,BootBench[key],'Synthetic');
    }
    dirty=false; sample=true;
    update();
  }
  function change(key,text,label) {
    if (sample) put(key==='before'?'after':'before','','');
    sample=false;
    put(key,text,label);
    dirty=sides.some(k=>$(k).value.trim());
    update();
  }
  for (const key of sides) {
    const file=$(key+'File');
    $(key+'Load').onclick = () => file.click();
    file.onchange = async () => {
      const f=file.files[0];
      if(!f) return;
      const rev=++req[key];
      file.value='';
      try {
        const data=await read(f);
        if(req[key]===rev)change(key,data,f.name);
      } catch(e){toast(e.message);}
    };
    $(key+'Clear').onclick=()=>{
      req[key]++;
      if (sample) {
        put(key,'','');
        sample=sides.some(k=>$(k).value.trim());
        update();
      } else change(key,'','');
      $(key).focus();
    };
    $(key).oninput=()=>{
      req[key]++;
      if(sample) put(key==='before'?'after':'before','','');
      sample=false;
      dirty=sides.some(k=>$(k).value.trim());
      $(key+'Label').textContent=$(key).value?'Edited':'';
      $(key+'Label').title='';
      clearTimeout(pending);
      pending=setTimeout(()=>update(),120);
    };
  }
  function diff(v) {return v==null?'—':(v<0?'−':v>0?'+':'')+prettyUs(Math.abs(v));}
  function css(v) {return v==null || v===0?'': v<0?'faster':'slower';}
  function report() {
    const {span,pairs,issues,from,to}=comparison;
    const usable=span.beforeUs!=null;
    const single=!$('after').value.trim();
    const max=pairs.reduce((n,t)=>Math.max(n,t.beforeUs||0,t.afterUs||0),1);
    const bar=(n,cls)=>n==null?'':`<i class="${cls}" style="width:${100*n/max}%"></i>`;
    const row=p=>`<tr class="${p.label===to?'atEnd':''}"><th scope="row">${esc(p.label)}</th>
      <td class="timing"><div>${bar(p.beforeUs,'a')+bar(p.afterUs,'b')}</div></td>
      <td>${prettyUs(p.beforeUs)}</td><td>${prettyUs(p.afterUs)}</td>
      <td class="${css(p.deltaUs)}">${diff(p.deltaUs)}</td></tr>`;
    let html=`<div class="logHeader"><div><h2>${sample?(single?'One synthetic capture':'Synthetic example'):single?'One capture':'Capture comparison'}</h2>
      <p>${from&&to?esc(from)+' → '+esc(to):'Select two reliable checkpoints.'}</p></div>
      <div class="logDelta"><b class="${css(span.deltaUs)}">${single?prettyUs(span.beforeUs):diff(span.deltaUs)}</b>
      <span>${single?'Elapsed from start':'After minus before'}</span></div></div>`;
    if (!usable || (!single && span.deltaUs==null)) {
      html+='<p class="advice">Choose two different labels in order, each present once per run. Clear After to measure one log.</p>';
    }
    if (issues.length) html+=`<div class="logIssues">${issues.map(i=>`<p><b>${esc(i.code)} · L${i.line}</b> ${esc(i.message)}</p>`).join('')}</div>`;
    if(pairs.length)html+=`<div class="tableScroll" tabindex="0"><table><thead><tr><th scope="col">Checkpoint</th><th class="timing" scope="col">Since start</th>
      <th scope="col"><i class="marker a"></i>Before</th><th scope="col"><i class="marker b"></i>After</th><th scope="col">Change</th></tr></thead>
      <tbody>${pairs.map(row).join('')}</tbody></table></div>`;
    $('logResults').innerHTML=html;
    $('logNotes').textContent=(sample?'Illustrative timestamps only. Loading your own log clears the other example. ':'')+
      'Each row measures from the selected start. The end selects the headline interval. Repeat on the same board under comparable load. Scheduling can shift a marker.';
    $('saveLogs').disabled=!pairs.length;
  }
  function update(explicit=false) {
    clearTimeout(pending);
    const opt=explicit?{from:$('from').value,to:$('to').value}:{};
    comparison=BootStamps.compare($('before').value,$('after').value,opt);
    const options=comparison.pairs.map(p=>`<option value="${esc(p.label)}">${esc(p.label)}</option>`).join('');
    for(const key of ['from','to']){
      $(key).innerHTML='<option value="">Auto</option>'+options;
      $(key).value=comparison[key]||'';
      $(key).disabled=!options;
    }
    report();
  }
  for(const id of ['from','to'])$(id).onchange=()=>update(true);
  $('autoLogs').onclick=()=>update();
  $('resetLogs').onclick=()=>{
    if (dirty)dialog('Load synthetic timestamps?', '<p>This replaces both logs in the browser. It leaves files on disk alone.</p>',
      [['Cancel',()=>{},true],['Load example',loadExample]]);
    else loadExample();
  };
  $('saveLogs').onclick=()=>{
    update(true);
    download('bootlane-timestamps.json',{example:sample,...comparison});
  };
  loadExample();
})();
