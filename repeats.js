'use strict';
(() => {
  const { $, icon, escape:esc, read, dialog, download } = UI;
  const sides = ['before','after'];
  const pretty = us => (us / 1000).toLocaleString('en-US',{maximumFractionDigits:4})+' ms';
  const inputs = {before:0,after:0};
  const busy = new Set();
  const errors = {};
  const exampleHint = $('logHint').innerHTML;
  let groups, sample, report;
  const pairButtons = $('resetLogs').parentNode;
  const controls = document.createElement('div');
  controls.className = 'barActions';
  controls.hidden = true;
  controls.innerHTML = `<button class="outline" id="resetSeries">Load example</button>
    <button class="solid" id="saveSeries">${icon('save')}Export JSON</button>`;
  pairButtons.after(controls);
  function mode(many) {
    $('logHint').innerHTML = many ?
      'Compare the same two QNX checkpoints across boots. Choose 3–30 logs per side, up to 5 MiB per group.' : exampleHint;
    pairButtons.hidden = $('logPair').hidden = many;
    controls.hidden = $('seriesView').hidden = !many;
    $('manyBoots').setAttribute('aria-pressed',String(many));
    $('oneBoot').setAttribute('aria-pressed',String(!many));
  }
  $('manyBoots').onclick = ()=>mode(true);
  $('oneBoot').onclick = ()=>mode(false);
  $('seriesGroups').innerHTML=sides.map(key=>`<section class="pane">
    <div class="subhead"><h2>${key==='before'?'Before':'After'}</h2><span class="logSource" id="${key}Count"></span>
    <input type="file" id="${key}Batch" aria-label="${key} logs" hidden multiple>
    <button class="outline" id="${key}Multi" aria-label="Open ${key} logs">${icon('open')}Open logs</button></div></section>`).join('');

  function anchors() {
    const first = groups.before[0];
    const marks = first ? BootStamps.parse(first.text).marks : [];
    const labels = Array.from(new Set(marks.map(m=>m.label)));
    for (const key of ['sFrom','sTo']) {
      const el=$(key);
      el.replaceChildren(...labels.map(label=>new Option(label,label)));
      el.disabled=!labels.length;
      if (labels.length) el.selectedIndex=key==='sFrom'?0:labels.length-1;
    }
  }
  function explain(message) {
    const note = document.createElement('p');
    note.className = 'seriesError';
    note.textContent = message;
    $('seriesResult').replaceChildren(note);
  }
  function paint() {
    report=null;
    $('saveSeries').disabled=true;
    for (const s of sides) {
      $(s+'Count').textContent = busy.has(s)?'Reading…':
        (sample?'Synthetic · ':'')+groups[s].length+' logs';
    }
    if (busy.size) return explain('Reading captures locally…');
    if (Object.keys(errors).length) return explain(Object.values(errors).join(' '));
    if (sides.some(s=>!groups[s].length)) return explain('Open a set of logs for each side. One boot per file.');
    const raw=$('sLimit').value.trim();
    if (!/^\d+(?:\.\d{1,3})?$/.test(raw)) return explain('Enter a positive deadline in ms with up to three decimal places.');
    const [whole,part='']=raw.split('.');
    const deadlineUs=Number(whole+part.padEnd(3,'0'));
    try {
      report=BootSeries.evaluate(groups.before,groups.after,{from:$('sFrom').value,to:$('sTo').value,deadlineUs});
    } catch(e) { return explain(e.message); }
    $('saveSeries').disabled=false;
    const {before,after,issues}=report;
    if (issues.length) {
      $('seriesResult').innerHTML=`<div class="logIssues" tabindex="0" role="region" aria-label="Invalid captures"><h2>Comparison unavailable</h2><p>Resolve every capture before comparing groups.</p>${
        issues.map(i=>`<p><b>${esc(i.side)} · ${esc(i.name)} · L${i.line} · ${i.code}</b> ${esc(i.message)}</p>`).join('')}</div>`;
      return;
    }
    const delta=after.stats.medianUs-before.stats.medianUs;
    const diff=delta===0?'Same median':`Median ${pretty(Math.abs(delta))} ${delta<0?'faster':'slower'}`;
    const n=after.stats.misses;
    const late=n?`${n} of ${after.runs.length} late in the new build`:'New build within deadline on every run';
    const scale=Math.max(before.stats.maxUs,after.stats.maxUs,deadlineUs)*1.03;
    const col=(title,data)=>`<section><div class="seriesLead"><h3>${title}</h3>
      <span>${data.stats.misses}/${data.runs.length} late</span></div>
      <div class="seriesStats"><div>Median<b>${pretty(data.stats.medianUs)}</b></div>
      <div>Slowest<b>${pretty(data.stats.maxUs)}</b></div></div>
      <ul>${data.runs.map(r=>`<li class="${r.missed?'tardy':''}"><span>${esc(r.name)}</span>
        <div class="meter" aria-hidden="true"><i style="width:${100*r.elapsedUs/scale}%"></i></div>
        <strong>${pretty(r.elapsedUs)}${r.missed?' late':''}</strong></li>`).join('')}</ul></section>`;
    $('seriesResult').innerHTML=`<div class="logHeader"><div><h2>${diff}</h2>
      <p>${sample?'Synthetic · ':''}${esc(report.from)} → ${esc(report.to)} · ${pretty(deadlineUs)} deadline</p></div>
      <strong class="seriesOutcome ${n?'late':''}">${late}</strong></div>
      <div class="seriesRows" style="--deadline:${100*deadlineUs/scale}%">${col('Before',before)}${col('After',after)}</div>`;
  }
  function example() {
    for (const s of sides) { inputs[s]++; delete errors[s]; }
    busy.clear();
    groups=BootSeries.example();
    sample=true;
    $('sLimit').value='1300';
    anchors();
    paint();
  }
  for (const side of sides) {
    const picker=$(side+'Batch');
    $(side+'Multi').onclick=()=>picker.click();
    picker.onchange=async()=>{
      const files=Array.from(picker.files);
      picker.value='';
      if (!files.length) return;
      const rev=++inputs[side];
      if (sample) { groups={before:[],after:[]}; sample=false; }
      groups[side]=[];
      delete errors[side];
      busy.add(side);
      paint();
      try {
        if(files.length<3||files.length>30) throw new Error('Open 3–30 captures together.');
        if(files.reduce((sum,f)=>sum+f.size,0)>5242880) throw new Error('Keep the group within 5 MiB.');
        const data=await Promise.all(files.map(async file=>({name:file.name, text:await read(file)})));
        if(rev===inputs[side]) groups[side]=data;
      } catch(e) {
        if(rev===inputs[side]) errors[side]=side+' group. '+e.message;
      } finally {
        if(rev===inputs[side]) {
          busy.delete(side);
          if (side==='before'||!groups.before.length) anchors();
          paint();
        }
      }
    };
  }
  for (const id of ['sFrom','sTo']) $(id).onchange=paint;
  $('sLimit').oninput=paint;
  $('resetSeries').onclick=()=>{
    if (sample) example();
    else dialog('Load synthetic boots?', '<p>Replace both groups in this tab. Files on disk stay untouched.</p>',
      [['Cancel',()=>{},true],['Load example',example]]);
  };
  $('saveSeries').onclick=()=>{
    if (report) download('bootlane-repeated.json',{example:sample,...report});
  };
  example();
})();
