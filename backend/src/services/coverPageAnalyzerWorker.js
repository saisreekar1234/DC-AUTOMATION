'use strict';

// Runs analyzeTemplate() in its own thread so a slow PDF can never freeze the web server
// (Node runs everything else - including the Project Manager - on the main thread).
const { parentPort, workerData } = require('worker_threads');
const { analyzeTemplate } = require('./coverPageTemplateAnalyzer');

(async () => {
  try {
    const result = await analyzeTemplate(Buffer.from(workerData.bytes), workerData.options || {});
    parentPort.postMessage({ ok: true, result });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: error.message });
  }
})();
