// One capture per boot. Do not treat successive rows of a log as independent runs.
(function () {
  'use strict';
  const stamps = typeof module === 'object' && module.exports ? require('./stamps.js') : globalThis.BootStamps;

  function group(captures, side, { from, to, deadlineUs }, issues) {
    if (!Array.isArray(captures) || captures.length < 3 || captures.length > 30)
      throw new Error('Select 3 to 30 logs for ' + side + '.');
    const runs = captures.map(({ name, text }, index) => {
      const id = index+1;
      const result = stamps.compare(text, '', {from,to});
      const elapsedUs = result.span.beforeUs;
      if (elapsedUs == null) {
        const problem = result.issues.find(i=>i.severity==='error') ||
          result.issues.find(i=>['REVERSED_INTERVAL','ANCHOR_UNAVAILABLE'].includes(i.code));
        issues.push({ side, id, name, line:problem?.line || 1, code:problem?.code || 'NO_INTERVAL',
          message:problem?.message.replace(/^\[Before\] /,'') || 'Could not measure the selected interval.' });
      }
      return { id, name, elapsedUs, missed:elapsedUs==null ? null : elapsedUs>deadlineUs };
    });
    if (runs.some(r=>r.elapsedUs==null)) return {runs, stats:null};
    const sorted = [...runs].sort((a,b)=>a.elapsedUs-b.elapsedUs);
    const low = sorted[Math.floor((runs.length-1)/2)].elapsedUs;
    const high = sorted[Math.floor(runs.length/2)].elapsedUs;
    const worst = sorted.at(-1);
    return { runs, stats:{ medianUs:low+(high-low)/2, maxUs:worst.elapsedUs, slowest:worst.id,
      misses:runs.filter(r=>r.missed).length } };
  }

  function evaluate(before, after, options) {
    const { from, to, deadlineUs } = options;
    if (![from,to].every(s=>typeof s==='string' && s.trim()) || from===to)
      throw new Error('Choose two different checkpoint labels.');
    if (!Number.isSafeInteger(deadlineUs) || deadlineUs<1)
      throw new Error('Choose a positive deadline in whole microseconds.');
    const issues = [];
    const a = group(before,'before',options,issues);
    const b = group(after,'after',options,issues);
    return { from, to, deadlineUs, before:a, after:b, issues,
      passed:!issues.length && b.stats.misses===0 };
  }

  // Non-uniform origins and one late candidate make the teaching case inspectable.
  function example() {
    function samples(prefix, spans) {
      return spans.map((span,i)=>{
        const name = prefix+'-0'+(i+1)+'.log';
        const origin = 100 + 13*i;
        const mark = (label,ms)=>`TIMESTAMP: (${label}) at ${((origin+ms)/1000).toFixed(6)} seconds`;
        return {name,text:[mark('Start',0),mark('Storage',Math.round(0.28*span)),mark('Ready',span)].join('\n')};
      });
    }
    return {before:samples('before',[1030,1160,1100,1260,1060]), after:samples('after',[640,720,680,1580,700])};
  }
  const api = { evaluate, example };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.BootSeries = api;
})();
