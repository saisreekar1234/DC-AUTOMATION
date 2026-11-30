const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');
const controller = require('../controllers/documentResponsibilityController');
const router = express.Router();

router.get('/projects/:projectId/responsibles', authMiddleware, controller.getProjectResponsibles);
router.put('/projects/:projectId/replace-responsible', authMiddleware, requireRole('admin'), controller.replaceProjectResponsible);

router.get('/:documentId/assignees', authMiddleware, controller.getAssignableUsers);
router.get('/:documentId/responsibility', authMiddleware, controller.getAssignment);
router.put('/:documentId/responsibility', authMiddleware, requireRole('admin'), controller.assignResponsiblePerson);

module.exports = router;
