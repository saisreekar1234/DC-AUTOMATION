'use strict';

// the real wiring: database repository + the document register as the knowledge source
const repo = require('./pmRepo');
const { createService } = require('./pmService');
const documentService = require('../documentService');
const planningService = require('../documentPlanningService');

async function docs(projectId) {
  const list = await documentService.getDocuments(projectId);
  let planning = [];
  try { planning = (await planningService.listPlanning(projectId)).items || []; } catch (e) { planning = []; }
  const byDoc = new Map(planning.map((p) => [p.document_id, p]));
  return list.map((d) => {
    const p = byDoc.get(d.id);
    return p ? Object.assign({}, d, { due_date: p.due_date, planning_responsible: p.responsible_person }) : d;
  });
}

module.exports = { service: createService({ repo, docs }), repo };
