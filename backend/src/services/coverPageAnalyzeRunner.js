'use strict';

// analyzeInWorker(pdfBytes, { sample }) -> same result as analyzeTemplate(), computed in a worker thread.
// If a worker cannot be started the analysis runs in-process (slower for the server, same result).
const path = require('path');
const { Worker } = require('worker_threads');
const { analyzeTemplate } = require('./coverPageTemplateAnalyzer');

function analyzeInWorker(pdfBytes, options = {}) {
  return new Promise((resolve, reject) => {
    let worker;
    let finished = false;
    const timeoutMs = options.timeoutMs || 90000;

    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (worker) worker.terminate();
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Template analysis timed out')), timeoutMs);

    const clean = { sample: options.sample || null };
    try {
      worker = new Worker(path.join(__dirname, 'coverPageAnalyzerWorker.js'), { workerData: { bytes: new Uint8Array(pdfBytes), options: clean } });
    } catch (error) {
      clearTimeout(timer);
      finished = true;
      return analyzeTemplate(pdfBytes, clean).then(resolve, reject);
    }

    worker.once('message', (m) => (m.ok ? finish(resolve, m.result) : finish(reject, new Error(m.error))));
    worker.once('error', (error) => finish(reject, error));
    worker.once('exit', (code) => { if (!finished) finish(reject, new Error('Analysis worker stopped (code ' + code + ')')); });
  });
}

module.exports = { analyzeInWorker };
