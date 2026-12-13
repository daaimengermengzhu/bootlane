'use strict';
// The exercises run against the same analyzer and log reader as the workbench.
(() => {
  const { $, escape:esc, icon, pretty, prettyUs, download } = UI;
  const { analyze, applyMove } = BootAnalysis;
  const sample=BootBench.kiosk, initial=analyze(sample), proposed=applyMove(sample,initial.move);
  const originalLines=sample.split('\n');
  const storage = initial.gates.find(g=>g.path==='/dev/sd0');
  const taskNames=['Trace the path','Move the wait','Read a capture','Try your board'];
  const codeButton=(n,t,choice)=> `<button data-answer="${choice}" class="option"><span>L${n}</span><code>${esc(t)}</code></button>`;
  const title=(a,b)=>`<h1>${a}</h1><p class="lead">${b}</p>`;
  const pages=[
    ()=>title('Why is the panel late?', 'A kiosk should draw its first frame from storage. The file has a five-second pause. Find the command that could end it.')+
      `<div class="labPrompt">${icon('signal')}<div><small>QNX 8.0 · Inline startup script</small>
       <code>L${storage.line}  waitfor /dev/sd0 5.0</code></div></div>
       <p>The process manager reads the boot script in order. Its built-in <code>waitfor</code> polls a pathname until the check succeeds or the limit expires. It can continue after a timeout with the device still missing.</p>
       <h3>Which line starts the storage driver?</h3>
       <div class="options">${[7,11,15].map(n=>codeButton(n,originalLines[n-1].trim(),n)).join('')}</div>
       <p class="feedback" id="feedback" role="status">Pick the launch, then look at the line numbers.</p>
       <button class="plainLink" data-action="kiosk">Inspect the full script ${icon('arrow')}</button>`,
    ()=>title('Protect the first reader','Move the check below the storage launch. See how far you can move it while still protecting the first read.')+
      `<p>The driver needs an assumed <b>240 ms</b>. The cache can run independently for <b>180 ms</b>. Polls are modeled every 100 ms. All three values are teaching assumptions.</p>
       <div class="exercise">
        <label for="where">Place <code>waitfor /dev/sd0 5.0</code></label>
        <select id="where">
         <option value="0">Before the driver</option><option value="11">Right after the driver</option>
         <option value="13">After the cache, before the reader</option><option value="15">After the first read</option>
        </select>
        <div id="experiment" aria-live="polite"></div>
       </div>
       <p>Changing the order can hide idle time behind unrelated work. On a busy CPU, the same change can slow the driver. Keep the original image and measure.</p>
       <button class="plainLink" data-action="copy">Open my placement in Startup ${icon('arrow')}</button>`,
    ()=>title('Use the same start twice','The counter origin can differ across boards. Subtract a common start from each end, then compare those intervals.')+
      `<div class="stampSamples">${['before','after'].map(key=>`<div><h3>${key==='before'?'Before':'After'} · synthetic run</h3>
        <pre>${esc(BootBench[key].split('\n').filter(l=>/Console|First frame/.test(l)).join('\n'))}</pre></div>`).join('')}</div>
        <h3>Which interval is shorter from Console to First frame?</h3>
        <div class="options">${['The first run','The second run','The raw endpoints tell us enough'].map((t,i)=>`<button class="option" data-answer="${i}">${t}</button>`).join('')}</div>
        <p class="feedback" id="feedback" role="status">Use both markers from each run. Check for repeated labels before comparing.</p>
        <a class="plainLink" href="#logs">Compare the full logs ${icon('arrow')}</a>`,
    ()=>title('Check a real buildfile','Use a known board package first. You can finish this exercise on the host without a QNX installation.')+
      `<ol class="steps">
       <li><h3>Find the direct checks</h3><p>Open the pinned Pi 5 buildfile. Look inside the <code>[+script]</code> block on lines 15–115. Select line 76. The line before it calls an SD driver via a shell. Find the separate console check on line 112.</p>
       <button data-action="rpi5" class="plainLink">Open rpi5.build ${icon('arrow')}</button></li>
       <li><h3>Set a review budget</h3><p>Run this in the repository root with Node 18 or later. The sample passes with two configured five-second caps. Substitute <code>samples/rpi4/rpi4.build</code> to exceed the budget with four caps.</p>
       <pre>node bootlane.cjs check samples/rpi5/rpi5.build --max-budget-ms 15000</pre>
       <p>This checks the direct script. Commands inside shell helpers require their own review. The Pi 5 limit says nothing about the board’s boot speed.</p></li>
       <li><h3>Plan one reversible change</h3><p>In a working copy, locate the first consumer and verify every dependency. Keep <code>reopen</code> in place. It also redirects the standard streams. Only move a wait across work known to be independent. Compare the old and new buildfiles.</p></li>
       <li><h3>Measure on target, if available</h3><p>For a BCM2712 board use the complete Raspberry Pi 5 BSP with QNX SDP 8.0 and its required packages. Confirm the <code>timestamp</code> utility is in the image. Add the same uniquely named markers before and after the affected sequence in both builds.</p>
       <pre>/proc/boot/timestamp -s "Storage start"
# Keep the real sequence between the markers.
/proc/boot/timestamp -s "First read returned"</pre>
       <p>Use a working console. The <code>-s</code> flag writes to standard output. A foreground probe adds work. Background probes introduce scheduling uncertainty. Use identical probes, then rebuild each variant following the <a href="https://www.qnx.com/developers/docs/BSP8.0/com.qnx.doc.bsp_raspberrypi.bcm2712.rpi5_8.0/topic/common/bsp_build.html" target="_blank" rel="noreferrer">BSP instructions</a>. Capture one boot per log.</p>
       <pre>node bootlane.cjs compare before.log after.log --from "Storage start" --to "First read returned"</pre>
       <p>Repeat under comparable load. Confirm the first read succeeded. Check the trace with <code>tracelogger</code> before accepting a speedup. Roll back if a service fails or elapsed time grows.</p></li>
       </ol>
       <p>References from QNX • <a href="https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/m/mkifs.html" rel="noreferrer" target="_blank">mkifs</a> · <a href="https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.fastboot/topic/fb_consider_waitfor_placement.html" rel="noreferrer" target="_blank">Wait placement</a> · <a href="https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/timestamp.html" rel="noreferrer" target="_blank">Timestamp</a></p>`
  ];
  let page=0, choice=0, experiment=sample;
  const answers=new Map();
  function render() {
    $('lab').innerHTML=`<div class="labShell">
      <aside class="lessons">
        <span class="lessonTag">Codelab · 8 min</span>
        <h2>One wait.<br>Five seconds.</h2>
        <div class="lessonNav">${taskNames.map((x,n)=>`<button data-page="${n}" ${n===page?'aria-current="step"':''}>
          <span>0${n+1}</span>${x}${answers.get(n)?.ok?icon('ok'):''}</button>`).join('')}</div>
        <p>For QNX SDP 8.0 developers. The first three steps use a fictional kiosk and simulated times.</p>
        <button class="plainLink" data-action="file">${icon('save')}Get kiosk.build</button>
      </aside>
      <article class="lesson pane">
        ${pages[page]()}
        <div class="lessonFoot">
         <button class="quiet" data-page="${page-1}" ${page===0?'disabled':''}>Back</button>
         <button class="solid" data-page="${(page+1)%pages.length}">${page===3?'Start over':'Next step'} ${icon('arrow')}</button>
        </div>
      </article></div>`;
    if (page===1) { $('where').value=String(choice); run(); $('where').onchange=run; }
    if (answers.has(page) && $('feedback')) answer(answers.get(page).value);
  }
  function run() {
    choice=Number($('where').value);
    experiment=choice?applyMove(sample,{...initial.move,after:choice}):sample;
    const r=choice===13?analyze(proposed):analyze(experiment);
    const unsafe=r.issues.some(i=>i.code==='EARLY_USE');
    const ok=choice===13&&!unsafe;
    answers.set(1,{ok});
    const explanation=choice===0?'Storage has not started during the wait.':unsafe?'Too late. The first reader runs before the device is ready.':
      ok?'The reader is protected. Independent work absorbs part of the delay.':'The check protects the reader. Can the cache run sooner?';
    $('experiment').innerHTML=`<div class="tryTime"><strong>${pretty(r.projectionMs)}</strong> modeled <span>${pretty(r.budgetMs)} in limits</span></div>
      <div class="tryBar"><i style="width:${Math.min(100,r.projectionMs*100/initial.projectionMs)}%;background:${unsafe?'var(--red)':'var(--teal)'}"></i></div>
      <p>${explanation}</p>`;
  }
  function answer(value) {
    const ok=value===(page===0?11:1);
    answers.set(page,{ok,value});
    for(const btn of $('lab').querySelectorAll('[data-answer]'))btn.setAttribute('aria-pressed',String(Number(btn.dataset.answer)===value));
    const span=BootStamps.compare(BootBench.before,BootBench.after,{from:'Console',to:'First frame'}).span;
    $('feedback').textContent=page===0
      ? ok?'Exactly. The launch is on line 11. The wait on line 9 runs too early.':
        value===7?'That line redirects the console. Find the block device manager.':'That is the first reader. Which line creates its disk?'
      : ok?`Correct. The first interval is ${prettyUs(span.beforeUs)}. The second is ${prettyUs(span.afterUs)}.`:
        'Subtract the Console time in each log from its own First frame time. Compare the two results.';
    $('feedback').classList.toggle('correct',ok);
  }
  $('lab').onclick=e=>{
    const btn=e.target.closest('button');
    if (!btn) return;
    const {page:n,answer:a,action}=btn.dataset;
    if(n!=null && Number(n)>=0) {
      if(page===3&&n==='0'&&btn.classList.contains('solid')){answers.clear();choice=0;}
      page=Number(n);render();window.scrollTo(0,0);
    }else if(a!=null)answer(Number(a));
    else if(action==='copy')Workbench.openText(experiment,'experiment.build');
    else if (action==='file')download('kiosk.build',sample);
    else if (action)Workbench.openExample(action);
  };
  render();
})();
