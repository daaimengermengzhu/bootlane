'use strict';

const UI = (() => {
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g,
    c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const pretty = ms => ms == null ? 'Unknown' : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms + ' ms';
  const prettyUs = us => us == null ? '—' : (us / 1000).toLocaleString('en-US',{maximumFractionDigits:3}) + ' ms';
  let hide;
  function toast(message) {
    clearTimeout(hide);
    $('toast').textContent = message;
    $('toast').hidden = false;
    hide = setTimeout(() => { $('toast').hidden = true; }, 4800);
  }
  function dialog(title, body, actions = []) {
    $('modalTitle').textContent = title;
    $('modalContent').innerHTML = body;
    $('modalContent').scrollTop = 0;
    $('modalActions').replaceChildren();
    for (const [text, fn, secondary] of actions) {
      const button = document.createElement('button');
      button.textContent = text;
      button.className = secondary ? 'outline' : 'solid';
      button.onclick = () => { $('modal').close(); fn(); };
      $('modalActions').append(button);
    }
    $('modal').showModal();
  }
  $('close').onclick = () => $('modal').close();
  $('modal').onclick = e => { if (e.target === $('modal') && e.clientX !== 0) {
    const r = e.target.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close();
  }};
  $('help').onclick = () => dialog('How to read Bootlane', `
    <p>Open a QNX 8.0 <code>mkifs</code> buildfile, or click <strong>Edit</strong> to paste a startup script. Select a row on the timeline to see which line could create that path. Click a highlighted line to jump back. Press Ctrl + Enter to analyze changes or Esc to cancel.</p>
    <h3>Two readings, two questions</h3>
    <p><strong>Limits</strong> adds the configured foreground timeouts in source order. This is the wait budget. It excludes other work and does not measure a boot.</p>
    <p><strong>Model</strong> projects an example using the source notes. A check polls immediately and at each interval. A foreground task takes its stated time. Unmodeled timing leaves this mode unavailable.</p>
    <h3>Tell the model what a command does</h3>
    <p>Place a note on the line just above a launch. Times are whole milliseconds.</p>
    <pre># @bootlane provides=/dev/panel ready=240
panel-manager &amp;
waitfor /dev/panel 0.5
# @bootlane needs=/dev/panel cost=30
show-image</pre>
    <p>Use <code>independent cost=180</code> only for work safe to run before a check. Mark a non-returning process <code>resident</code>. Notes describe assumptions for the host tool.</p>
    <h3>Verify every change</h3>
    <p>Driver name matches are leads. Shell helpers stay opaque. The preview edits only your browser copy. It cannot prove a device will start. Test a rebuilt image on your target and compare timestamp logs.</p>
    <p>Inputs stay in memory. Bootlane runs no input and uploads no files. Refreshing clears the workspace. Files must be plain UTF-8, up to 1 MiB.</p>`,
    [['Try the codelab', () => { location.hash = 'lab'; }]]);
  function download(filename, value) {
    const json = typeof value !== 'string';
    const data = new Blob([json ? JSON.stringify(value,null,2) + '\n' : value], {type:json?'application/json':'text/plain;charset=utf-8'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(data);
    a.download = filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 15000);
  }
  async function read(file) {
    if (!file || file.size === 0 || file.size > 1048576) throw new Error('Choose a nonempty text file of at most 1 MiB.');
    let text;
    try { text = new TextDecoder('utf-8',{fatal:true, ignoreBOM:true}).decode(await file.arrayBuffer()); }
    catch { throw new Error('Could not read this file as UTF-8. Try a plain text export.'); }
    if (text.includes('\0')) throw new Error('This file contains binary data. Select a text buildfile or log.');
    return text;
  }
  function route() {
    const view = ['logs','lab'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'startup';
    for (const key of ['startup','logs','lab']) $(key).hidden = key !== view;
    for (const a of document.querySelectorAll('.top nav a')) {
      if (a.hash.slice(1) === view) a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    }
    const title = {startup:'Startup analyzer', logs:'Compare boot logs', lab:'Hands-on codelab'};
    document.title = 'Bootlane · ' + title[view] + ' for QNX 8.0';
    window.scrollTo(0,0);
  }
  for (const menu of document.querySelectorAll('details.menu')) {
    document.addEventListener('click', e => {
      if (menu.open && (!menu.contains(e.target) || e.target.closest('button'))) menu.open = false;
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && menu.open) { menu.open=false; menu.querySelector('summary').focus(); }
    });
  }
  window.addEventListener('hashchange',route);
  route();
  return { $, escape, icon, pretty, prettyUs, toast, dialog, download, read };
})();

const Workbench = (() => {
  const { $, escape: esc, icon, pretty, toast, dialog, download, read } = UI;
  const { analyze, applyMove } = BootAnalysis;
  const choices = { kiosk:'kiosk.build', overlap:'storage.build', network:'network.build', timeout:'encoder.build',
    rpi4:'rpi4.build', rpi5:'rpi5.build' };
  let state, previous, preview, report, lines, selected, focusLine, sourcePage, renderKey, editing = false;
  let metric = 'model', userMetric = 'model', request = 0;
  const perPage = 1200;
  function guard(action) {
    if (editing || preview || state.changed)
      dialog('Replace this working copy?', '<p>Export any changes you want to keep. The original file on disk stays intact.</p>',
        [['Go back',()=>{},true],['Replace copy',action]]);
    else action();
  }
  async function sample(key) {
    if (!Object.hasOwn(choices,key)) return;
    let text = BootBench[key];
    const ticket = ++request;
    if (!text) {
      const rel = 'samples/' + key + '/' + choices[key];
      if (location.protocol === 'file:') {
        dialog('Choose the local board file', `<p>Browsers restrict cross-file reads when opened directly. Select <code>${rel}</code> from the extracted folder. You can also open the hosted app.</p>`,
          [['Choose file', () => $('choose').click()]]);
        return;
      }
      try {
        const res = await fetch(rel, {credentials:'omit'});
        if (!res.ok) throw new Error();
        text = await read(await res.blob());
        if (!text.includes('[+script]')) throw new Error();
      } catch {
        if (ticket === request) toast('The board file could not load. Open a local .build file instead.');
        return;
      }
    }
    if (ticket !== request) return;
    load({text,name:choices[key],kind:key.startsWith('rpi')?'QNX BSP':'Example',mode:'auto'});
  }
  function load(next) {
    request++; preview = previous = null; editing = false;
    state = next; userMetric = 'model';
    $('issues').open = false;
    render();
  }
  function edit() {
    if (preview) return;
    if (editing) return;
    request++;
    editing = true;
    const editor = $('editor');
    editor.value = state.text.replace(/^\uFEFF/,'');
    updateEditing();
    editor.focus();
    const line = Math.max(1,focusLine || 1);
    const pos = lines.slice(0,line-1).reduce((n,s) => n+s.length+1,0);
    editor.setSelectionRange(pos,pos);
    editor.scrollTop = Math.max(0,(line-5) * parseFloat(getComputedStyle(editor).lineHeight));
  }
  function updateEditing() {
    $('edit').hidden = editing;
    $('editor').hidden = !editing;
    $('source').hidden = editing;
    $('legend').hidden = editing;
    $('editActions').hidden = !editing;
    $('editor').parentElement.classList.toggle('editing',editing);
    $('mode').disabled = editing || !!preview;
    $('edit').disabled = !!preview;
    $('undo').disabled = !previous || editing || !!preview;
    $('open').disabled = editing;
    $('saveMenu').hidden = editing;
    $('sourceMeta').textContent = editing ? 'Ctrl + Enter to analyze' : `${lines.length.toLocaleString('en-US')} lines · ${report.commandCount} commands`;
    document.querySelector('.reading').inert = editing;
    document.querySelector('.reading').classList.toggle('inactive',editing);
  }
  function apply() {
    const body = $('editor').value;
    if (body.length > 1048576 || body.includes('\0')) return toast('Use plain text no longer than 1,048,576 characters.');
    const text = (state.text.startsWith('\uFEFF')?'\uFEFF':'') + body.replace(/\n/g, state.text.includes('\r\n') ? '\r\n' : '\n');
    editing = false;
    if (state.text !== text) {
      previous = state;
      state = { ...state, text, changed:true };
    }
    render();
  }

  function render() {
    const current = preview || state;
    report = analyze(current.text, {mode:current.mode});
    lines = current.text.replace(/^\uFEFF/,'').split(/\r\n?|\n/);
    $('fileLabel').textContent = current.name;
    $('fileKind').textContent = preview ? 'Preview' : current.changed ? 'Edited' : current.kind;
    $('mode').value = current.mode;
    $('mode').options[0].textContent = report.mode === 'build' ? 'Auto · Buildfile' : 'Auto · Script';
    $('previewBar').hidden = !preview;
    metric = report.projectionMs == null ? 'limits' : userMetric;
    renderKey = '';
    updateEditing();
    const initial = report.gates.find(g=>g.severity==='error') ?? report.gates.find(g=>g.severity==='warning') ??
      report.gates.find(g=>g.line===current.pin) ?? report.gates.find(g=>g.line===report.move?.line) ?? report.gates[0];
    selected = initial;
    const blocking = report.issues.find(i=>i.severity==='error');
    focusLine = initial?.line || blocking?.line || report.issues[0]?.line || 1;
    drawTraces();
    drawSource(true);
    showDetail();
    findings();
    if (blocking && initial?.severity !== 'error') $('issues').open = true;
    if (preview) {
      const before = preview.beforeMs, after = report.projectionMs;
      const summary = before != null && after != null ? ` · ${pretty(before)} → ${pretty(after)} modeled` : '';
      $('moveSummary').textContent = `L${preview.originalLine} → L${preview.pin}${summary}`;
    }
  }

  function highlight(text) {
    if (/^\s*#/.test(text)) return '<span class="comment">'+esc(text)+'</span>';
    if (text.length>1500) return esc(text);
    let html = '', last = 0;
    const re = /\[[^\]\n]{1,140}\]|"(?:[^"\\]|\\.)*"|\b(?:display_msg|waitfor|reopen|procmgr_symlink|if_up)\b|\/[a-zA-Z0-9_./-]+|&$|\b[0-9.]+\b/g;
    for (const m of text.matchAll(re)) {
      const c = m[0].slice(0,1);
      const cls = c==='['?'modifier': c==='"'||c==='/'?'path':/[0-9]/.test(c)?'num':'op';
      html += esc(text.slice(last,m.index)) + '<span class="'+cls+'">'+esc(m[0])+'</span>';
      last=m.index+m[0].length;
    }
    return html+esc(text.slice(last));
  }
  function drawSource(center=false) {
    const box = $('source');
    const start = Math.floor((focusLine-1)/perPage)*perPage;
    const go = dir => `<button class="pageStep" data-page="${dir}">${dir>0?'Next lines ↓':'↑ Previous lines'}</button>`;
    const byLine = new Set(report.gates.flatMap(g=>[g.line,g.producer?.line]));
    const key = String(start);
    if (renderKey !== key) {
      renderKey = key;
      sourcePage = start;
      box.innerHTML = (start>0 ? go(-1) : '') + lines.slice(start,start+perPage).map((text,i)=>{
        const n = i+start+1;
        return `<div class="codeRow" data-line="${n}"><button tabindex="${byLine.has(n)?0:-1}" title="Go to line ${n}" aria-label="Line ${n}">${n}</button><code>${highlight(text)}</code></div>`;
      }).join('') + (lines.length>start+perPage?go(1):'');
    }
    box.querySelectorAll('.linked,.chosen,.look').forEach(el=>el.classList.remove('linked','chosen','look'));
    const row=n=>box.querySelector('[data-line="'+n+'"]');
    row(selected?.producer?.line)?.classList.add('linked');
    row(selected?.line)?.classList.add('chosen');
    if(focusLine !== selected?.line && focusLine !== selected?.producer?.line) row(focusLine)?.classList.add('look');
    const target = row(focusLine);
    if (target && center) {
      const top = target.offsetTop;
      const h = box.clientHeight;
      box.scrollTop = lines.length < 28 ? Math.max(0,top-h*.51) : Math.max(0,top-h*.44);
      box.scrollLeft = 0;
    }
  }

  const descriptions = {
    forward: 'The check comes first', earlier:'A launch comes first', modeled:'Path fits the model',
    boundary:'A poll lands on the limit', timeout:'Path misses its deadline', loop:'Check the link chain',
    unknown:'Provider unconfirmed', ambiguous:'Multiple possible sources', interface:'Check the interface by name',
    detached:'This wait runs separately', invalid:'Check the command', unreached:'Earlier launch may block'
  };
  function jump(line, keep=false) {
    focusLine = line;
    if (!keep) {
      const g = report.gates.find(x=>x.line===line) ?? report.gates.find(x=>x.producer?.line===line || x.trail.some(l=>l.line===line));
      if (g) selected = g;
    }
    drawSource(true);
    for (const b of $('traces').querySelectorAll('[data-gate]')) b.setAttribute('aria-pressed',String(Number(b.dataset.gate)===selected?.line));
    showDetail();
  }

  function drawTraces() {
    const limits = metric==='limits';
    $('model').setAttribute('aria-pressed',String(!limits));
    $('limits').setAttribute('aria-pressed',String(limits));
    $('model').disabled=report.projectionMs==null;
    $('model').title = $('model').disabled?'Timing notes are incomplete. See Guide for details.':'Use declared timing notes';
    $('meterTitle').textContent = limits ? (report.unknownCaps?'Known limits only':'Total wait budget') : 'Modeled script time';
    const total = limits ? report.budgetMs : report.projectionMs;
    const value = pretty(total).split(' ');
    $('duration').innerHTML = `${value[0]} <small>${value[1]||''}</small>`;
    const usable = report.gates.filter(g=>!g.background);
    $('scopeCaption').textContent = limits ? `${usable.length} foreground check${usable.length===1?'':'s'} · Limits only. Board time is unknown.` :
      `${pretty(report.budgetMs)} wait budget · Based on source notes, not a board trace.`;
    if (!report.gates.length) {
      $('traces').innerHTML='<div class="blank">No direct path checks found.<br>Look for an inline [+script] block or choose Script.</div>';
      return;
    }
    let cursor=0;
    const axis = total>0 ? [0,.25,.5,.75,1].map(v=>`<span>${v===0?'0':Number((v*total/1000).toFixed(3))}${v===1?' s':''}</span>`).join('') : '';
    $('traces').innerHTML = `<div class="axis"><div>Path</div><div>${axis}</div><div>${limits?'Limit':'Wait'}</div></div>` +
    report.gates.map(g=>{
      const t = limits ? g.timeoutMs : g.waitedMs;
      const start = limits ? cursor : g.startMs;
      if (!g.background && t!=null) cursor += t;
      const place = v=>total>0&&v!=null?Math.min(100,100*v/total):0;
      const marked = g.severity!=='info';
      const provider = g.producer?.line ?? null;
      const attrs=`--at:${place(start)}%;--len:${place(t)}%`;
      const hint = (g.path || 'Missing path') + ' · ' + (provider?`Launch L${provider} · ${descriptions[g.state]}`:descriptions[g.state]);
      const mark = g.background || t==null ? '' : `<i class="segment${t===0?' zero':''}"></i>`;
      return `<button class="trace ${marked?'alertRow':''}" data-gate="${g.line}" aria-pressed="${selected===g}" title="${esc(hint)}">
        <span class="traceName"><b>L${g.line}</b><span>${esc(g.path||'Missing path')}</span></span>
        <span class="track" style="${attrs}">${mark}</span>
        <span class="traceTime">${g.background?'Async':pretty(t)}</span></button>`;
    }).join('');
  }

  function lineButton(line, text, cls='') {
    return `<button data-jump="${line}" class="lineLink ${cls}" title="Locate L${line}"><span>L${line}</span> ${esc(text)}</button>`;
  }
  function showDetail() {
    const g=selected;
    if (!g) {
      const cause = report.issues[0]?.message || 'Add a waitfor or reopen line to draw the timeline.';
      $('detail').innerHTML=`<h2>Review the source</h2><p>${esc(cause)}</p><a href="#lab">Open the codelab →</a>`;
      return;
    }
    const move = report.move?.line===g.line ? report.move : null;
    const late = g.state==='forward';
    const warning = g.severity!=='info';
    const displayStatus = ({forward:'Order conflict',modeled:'Modeled',earlier:'Inferred',interface:'Check name',detached:'Background',
      timeout:'Timed out',boundary:'Boundary',invalid:'Check inputs'})[g.state]||'Review';
    const heading = late ? 'The wait comes before the launch' : descriptions[g.state];
    const explain = late ?
      `${g.producer.source==='declared'?'The declared driver':'The likely driver'} starts on line ${g.producer.line}. With no other provider, ${esc(g.path)} cannot appear until the ${pretty(g.timeoutMs)} wait ends.` :
      esc(g.detail);
    const tracer = lineButton(g.line,g.kind+' '+g.path,'waitLine');
    const launch = g.producer ? lineButton(g.producer.line,g.producer.name,'launchLine') : '';
    const sequence = (late?[tracer,launch]:[launch,tracer]).filter(Boolean).join(icon('arrow'));
    let extra = '';
    if (g.producer?.source==='inferred') extra += `<p class="muted">${esc(g.producer.reason)}. Verify this match on the target.</p>`;
    if (g.trail.length) extra+=`<div class="trail">${g.trail.map(l=>lineButton(l.line,l.alias+' → '+l.target)).join('')}</div>`;
    if (g.state==='modeled' && g.producer?.atMs!=null)
      extra += `<p class="muted">Ready at ${pretty(g.producer.atMs)} · Check starts at ${pretty(g.startMs)} · Poll every ${g.pollMs} ms</p>`;
    const action = move && !preview ? `<div class="actionRow"><button id="preview" class="accent">${icon('swap')}Preview move</button><span>Move L${move.line} below L${move.after}</span></div>` : '';
    const link = preview ? 'Preview' : g.external ? 'External utility' : 'Internal command';
    $('detail').innerHTML = `<div class="eyebrow"><span class="flag ${warning?'warm':''}">${icon(warning?'warn':g.state==='modeled'?'ok':'info')}${displayStatus}</span><span>${link}</span></div>
      <h2>${esc(heading)}</h2><p>${explain}</p><div class="pair">${sequence}</div>${extra}${action}`;
    if ($('preview')) $('preview').onclick=previewMove;
  }
  function findings() {
    const issues=report.issues;
    const errors=issues.filter(e=>e.severity==='error').length;
    $('issueSummary').innerHTML=`<span class="dot ${errors?'hot':issues.length?'watch':''}"></span>${issues.length?issues.length+' finding'+(issues.length===1?'':'s'):'No findings in this scan'}`;
    $('issueList').innerHTML = issues.length ? issues.map(i=>
      `<button class="finding ${i.severity}" data-finding="${i.line}"><b>L${i.line}</b><span><strong>${esc(i.code.replaceAll('_',' ').toLowerCase())}</strong>${esc(i.message)}</span>${icon('arrow')}</button>`).join('') :
      '<p>This scan covers the visible script and declared assumptions. Check the built image and verify on hardware.</p>';
  }
  function previewMove() {
    const move=report.move;
    if (!move || preview || editing) return;
    preview={...state,text:applyMove(state.text,move),pin:move.after,changed:true,originalLine:move.line,beforeMs:report.projectionMs};
    userMetric='model';
    render();
    $('accept').focus({preventScroll:true});
    $('previewBar').scrollIntoView({block:'nearest'});
  }
  function goToLine(line) {
    jump(line,true);
    $('sourceBody').scrollIntoView({block:'nearest'});
  }
  $('traces').onclick = e => {
    const gate=e.target.closest('[data-gate]');
    if(gate) jump(Number(gate.dataset.gate));
  };
  $('source').onclick = e => {
    const row=e.target.closest('[data-line]'), pager=e.target.closest('[data-page]');
    if (pager) {
      focusLine = sourcePage + Number(pager.dataset.page)*perPage + 1;
      drawSource(true);
    } else if (row && !window.getSelection().toString()) {
      const n=Number(row.dataset.line);
      if(report.gates.some(g=>g.line===n||g.producer?.line===n||g.trail.some(l=>l.line===n))) jump(n);
      else { focusLine=n; drawSource(false); }
    }
  };
  $('detail').onclick = e => {
    const b=e.target.closest('[data-jump]');
    if(b)goToLine(Number(b.dataset.jump));
  };
  $('issueList').onclick = e => {
    const b=e.target.closest('[data-finding]');
    if (b) {
      const line=Number(b.dataset.finding);
      jump(line);
      $('sourceBody').scrollIntoView({block:'nearest'});
    }
  };
  $('accept').onclick = () => {
    previous=state;
    state={text:preview.text,kind:state.kind,mode:state.mode,name:state.name,pin:preview.pin,changed:true};
    preview=null;render();
    toast('Working copy updated. Use Export to save a file.');
  };
  $('discard').onclick=()=>{preview=null;render();};
  $('undo').onclick=()=>{if(previous){state=previous;previous=null;render();toast('Previous working copy restored.');}};
  for(const key of ['model','limits']) $(key).onclick=()=>{
    userMetric=metric=key; drawTraces();
  };
  $('sampleMenu').onclick = e => {
    const b=e.target.closest('[data-sample]');
    if(b) guard(()=>sample(b.dataset.sample));
  };
  $('mode').onchange=()=>{state={...state,mode:$('mode').value};render();};
  $('edit').onclick=edit;
  $('apply').onclick=apply;
  $('cancel').onclick=()=>{editing=false;updateEditing();drawSource(true);};
  $('editor').onkeydown=e=>{
    if (e.key==='Escape') $('cancel').click();
    if (e.key==='Enter'&&(e.ctrlKey||e.metaKey)) { e.preventDefault();apply(); }
  };
  $('open').onclick=()=>guard(()=>$('choose').click());
  $('choose').onchange=async()=>{
    const file=$('choose').files[0];
    $('choose').value='';
    if(!file) return;
    const id=++request;
    try {
      const text=await read(file);
      if(id===request) load({text,name:file.name,kind:'Local',mode:'auto'});
    }catch(e){toast(e.message);}
  };
  function plainName() {
    return state.name.replace(/\.[^.]+$/,'').replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,65)||'startup';
  }
  $('saveReport').onclick=()=>download(plainName()+'.bootlane.json',{input:state.name,preview:!!preview,...report});
  $('saveSrc').onclick=()=>download(plainName()+(preview?'-preview':'-copy')+(report.mode==='script'?'.txt':'.build'),(preview||state).text);
  let wasOpen = false;
  window.addEventListener('beforeprint', () => {
    wasOpen = $('issues').open;
    if (!$('startup').hidden) $('issues').open = true;
  });
  window.addEventListener('afterprint', () => { $('issues').open = wasOpen; });
  $('print').onclick=()=>window.print();
  sample('kiosk');
  return {
    openExample(key) {
      guard(()=>{location.hash='startup';sample(key);});
    },
    openText(text,name){
      guard(()=>{location.hash='startup';load({text,name,kind:'Codelab',mode:'auto'});});
    }
  };
})();
