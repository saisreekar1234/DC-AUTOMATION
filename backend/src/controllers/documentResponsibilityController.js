const service = require('../services/documentResponsibilityService');
const projectMemberService = require('../services/projectMemberService');
const pool = require('../config/database');

async function getAssignableUsers(req, res) {
  try {
    const documentId = Number(req.params.documentId);
    if (!Number.isInteger(documentId) || documentId <= 0) return res.status(400).json({ message: 'Invalid document ID' });
    const doc = await pool.query('SELECT project_id FROM documents WHERE id = $1', [documentId]);
    if (!doc.rowCount) return res.status(404).json({ message: 'Document not found' });
    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    if (!isAdmin && !(await projectMemberService.hasProjectAccess(doc.rows[0].project_id, req.user.user_id))) {
      return res.status(403).json({ message: 'You do not have access to this project' });
    }
    res.json(await service.listAssignableUsers(documentId));
  } catch (error) {
    console.error('GET ASSIGNEES ERROR', error);
    res.status(500).json({ message: 'Unable to load project members' });
  }
}

async function assignResponsiblePerson(req, res) {
  try {
    const documentId = Number(req.params.documentId);
    const responsibleUserId = Number(req.body.responsible_user_id);
    if (!Number.isInteger(documentId) || documentId <= 0 || !Number.isInteger(responsibleUserId) || responsibleUserId <= 0) {
      return res.status(400).json({ message: 'A valid document ID and responsible_user_id are required' });
    }
    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    const doc = await pool.query('SELECT project_id FROM documents WHERE id = $1', [documentId]);
    if (!doc.rowCount) return res.status(404).json({ message: 'Document not found' });
    if (!isAdmin && !(await projectMemberService.hasProjectAccess(doc.rows[0].project_id, req.user.user_id))) {
      return res.status(403).json({ message: 'You do not have access to this project' });
    }
    const assignment = await service.assignResponsiblePerson({
      documentId, responsibleUserId, assignedByUserId: req.user.user_id
    });
    res.status(201).json({ message: 'Responsible person assigned. The 14-day cycle has started.', assignment });
  } catch (error) {
    console.error('ASSIGN RESPONSIBLE PERSON ERROR', error);
    res.status(error.status || 500).json({ message: error.message || 'Unable to assign responsible person' });
  }
}

async function getAssignment(req, res) {
  try {
    const documentId = Number(req.params.documentId);
    const doc = await pool.query('SELECT project_id FROM documents WHERE id = $1', [documentId]);
    if (!doc.rowCount) return res.status(404).json({ message: 'Document not found' });
    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    if (!isAdmin && !(await projectMemberService.hasProjectAccess(doc.rows[0].project_id, req.user.user_id))) {
      return res.status(403).json({ message: 'You do not have access to this project' });
    }
    const assignment = await service.getActiveAssignment(documentId);
    res.json({ assignment });
  } catch (error) {
    console.error('GET ASSIGNMENT ERROR', error);
    res.status(500).json({ message: 'Unable to load document assignment' });
  }
}


async function getProjectResponsibles(req, res) {
  try {
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ message: 'Invalid project ID' });
    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    if (!isAdmin && !(await projectMemberService.hasProjectAccess(projectId, req.user.user_id))) return res.status(403).json({ message: 'You do not have access to this project' });
    res.json({ responsibles: await service.listProjectResponsibles(projectId) });
  } catch (error) { console.error('GET PROJECT RESPONSIBLES ERROR', error); res.status(500).json({ message: 'Unable to load project responsible people' }); }
}

async function replaceProjectResponsible(req, res) {
  try {
    const projectId = Number(req.params.projectId);
    const oldUserId = Number(req.body.old_responsible_user_id);
    const newUserId = Number(req.body.new_responsible_user_id);
    if (![projectId, oldUserId, newUserId].every(n => Number.isInteger(n) && n > 0)) return res.status(400).json({ message: 'Valid project, current person and replacement person are required' });
    if (String(req.user?.role || '').toLowerCase() !== 'admin') return res.status(403).json({ message: 'Only administrators can replace project responsibility' });
    const result = await service.replaceProjectResponsible({ projectId, oldUserId, newUserId, changedByUserId: req.user.user_id });
    res.json({ message: 'Project responsibility replaced successfully.', result });
  } catch (error) { console.error('REPLACE PROJECT RESPONSIBLE ERROR', error); res.status(error.status || 500).json({ message: error.message || 'Unable to replace project responsible person' }); }
}

module.exports = { getAssignableUsers, assignResponsiblePerson, getAssignment, getProjectResponsibles, replaceProjectResponsible };
