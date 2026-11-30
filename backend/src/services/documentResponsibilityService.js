const pool = require('../config/database');

async function listAssignableUsers(documentId) {
  const result = await pool.query(
    `SELECT u.id, u.name, u.email, u.role
       FROM documents d
       JOIN project_members pm ON pm.project_id = d.project_id
       JOIN users u ON u.id = pm.user_id
      WHERE d.id = $1 AND u.is_active = TRUE
      ORDER BY u.name`,
    [documentId]
  );
  return result.rows;
}

async function assignResponsiblePerson({ documentId, responsibleUserId, assignedByUserId }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const doc = await client.query(
      'SELECT id, project_id FROM documents WHERE id = $1 FOR UPDATE',
      [documentId]
    );
    if (!doc.rowCount) {
      const error = new Error('Document not found');
      error.status = 404;
      throw error;
    }

    const member = await client.query(
      `SELECT u.id, u.name, u.email
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
        WHERE pm.project_id = $1 AND pm.user_id = $2 AND u.is_active = TRUE`,
      [doc.rows[0].project_id, responsibleUserId]
    );
    if (!member.rowCount) {
      const error = new Error('The selected user is not an active member of this document project');
      error.status = 400;
      throw error;
    }

    await client.query(
      `UPDATE document_responsibility_assignments
          SET is_active = FALSE
        WHERE document_id = $1 AND is_active = TRUE`,
      [documentId]
    );

    const inserted = await client.query(
      `INSERT INTO document_responsibility_assignments
         (document_id, responsible_user_id, assigned_by_user_id, assigned_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING id, document_id, responsible_user_id, assigned_at`,
      [documentId, responsibleUserId, assignedByUserId || null]
    );

    // Retain the imported legacy name field for compatibility with existing MDR data.
    await client.query(
      'UPDATE documents SET responsible_person = $2 WHERE id = $1',
      [documentId, member.rows[0].name]
    );

    await client.query(
      `INSERT INTO project_responsibles(project_id, user_id, is_active, updated_by_user_id)
       VALUES ($1, $2, TRUE, $3)
       ON CONFLICT(project_id, user_id) DO UPDATE
         SET is_active = TRUE, deactivated_at = NULL, updated_by_user_id = EXCLUDED.updated_by_user_id`,
      [doc.rows[0].project_id, responsibleUserId, assignedByUserId || null]
    );
    await client.query('COMMIT');
    return { ...inserted.rows[0], responsible_name: member.rows[0].name, responsible_email: member.rows[0].email };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function getActiveAssignment(documentId) {
  const result = await pool.query(
    `SELECT a.id, a.document_id, a.responsible_user_id, a.assigned_at,
            a.reminder_sent_at, u.name AS responsible_name, u.email AS responsible_email,
            (a.assigned_at + INTERVAL '12 days') AS reminder_at,
            (a.assigned_at + INTERVAL '13 days') AS due_at
       FROM document_responsibility_assignments a
       JOIN users u ON u.id = a.responsible_user_id
      WHERE a.document_id = $1 AND a.is_active = TRUE
      LIMIT 1`,
    [documentId]
  );
  return result.rows[0] || null;
}

async function listAssignmentsForProject(projectId) {
  const result = await pool.query(
    `SELECT a.id, a.document_id, a.responsible_user_id, a.assigned_at,
            a.reminder_sent_at, u.name AS responsible_name, u.email AS responsible_email,
            (a.assigned_at + INTERVAL '12 days') AS reminder_at,
            (a.assigned_at + INTERVAL '13 days') AS due_at
       FROM document_responsibility_assignments a
       JOIN documents d ON d.id = a.document_id
       JOIN users u ON u.id = a.responsible_user_id
      WHERE a.is_active = TRUE AND d.project_id = $1
      ORDER BY a.assigned_at DESC`,
    [projectId]
  );
  return result.rows;
}



async function listProjectResponsibles(projectId) {
  const result = await pool.query(
    `SELECT pr.user_id, u.name, u.email, pr.is_active, pr.activated_at,
            pr.deactivated_at,
            COUNT(DISTINCT a.document_id) FILTER (WHERE a.is_active = TRUE)::int AS active_document_count
       FROM project_responsibles pr
       JOIN users u ON u.id = pr.user_id
       LEFT JOIN documents d ON d.project_id = pr.project_id
       LEFT JOIN document_responsibility_assignments a
         ON a.document_id = d.id AND a.responsible_user_id = pr.user_id AND a.is_active = TRUE
      WHERE pr.project_id = $1
      GROUP BY pr.user_id, u.name, u.email, pr.is_active, pr.activated_at, pr.deactivated_at
      ORDER BY pr.is_active DESC, u.name`, [projectId]
  );
  return result.rows;
}

async function replaceProjectResponsible({ projectId, oldUserId, newUserId, changedByUserId }) {
  if (Number(oldUserId) === Number(newUserId)) {
    const error = new Error('The replacement person must be different from the current person.');
    error.status = 400; throw error;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
    const members = await client.query(
      `SELECT u.id, u.name FROM project_members pm JOIN users u ON u.id = pm.user_id
        WHERE pm.project_id = $1 AND pm.user_id = ANY($2::int[]) AND u.is_active = TRUE`,
      [projectId, [oldUserId, newUserId]]
    );
    if (members.rowCount !== 2) {
      const error = new Error('Both people must be active members of this project.');
      error.status = 400; throw error;
    }
    const oldMember = members.rows.find(x => Number(x.id) === Number(oldUserId));
    const newMember = members.rows.find(x => Number(x.id) === Number(newUserId));
    const docs = await client.query(
      `SELECT d.id FROM documents d
        JOIN document_responsibility_assignments a ON a.document_id = d.id AND a.is_active = TRUE
       WHERE d.project_id = $1 AND a.responsible_user_id = $2 FOR UPDATE OF d`,
      [projectId, oldUserId]
    );
    await client.query(
      `INSERT INTO project_responsibles(project_id,user_id,is_active,updated_by_user_id)
       VALUES ($1,$2,FALSE,$3) ON CONFLICT(project_id,user_id)
       DO UPDATE SET is_active=FALSE,deactivated_at=NOW(),updated_by_user_id=EXCLUDED.updated_by_user_id`,
      [projectId, oldUserId, changedByUserId || null]
    );
    await client.query(
      `INSERT INTO project_responsibles(project_id,user_id,is_active,updated_by_user_id)
       VALUES ($1,$2,TRUE,$3) ON CONFLICT(project_id,user_id)
       DO UPDATE SET is_active=TRUE,activated_at=NOW(),deactivated_at=NULL,updated_by_user_id=EXCLUDED.updated_by_user_id`,
      [projectId, newUserId, changedByUserId || null]
    );
    const transferredIds = [];
    for (const doc of docs.rows) {
      await client.query(
        `UPDATE document_responsibility_assignments SET is_active=FALSE
          WHERE document_id=$1 AND is_active=TRUE`, [doc.id]);
      const inserted = await client.query(
        `INSERT INTO document_responsibility_assignments
           (document_id,responsible_user_id,assigned_by_user_id,assigned_at)
         VALUES ($1,$2,$3,NOW()) RETURNING id`,
        [doc.id, newUserId, changedByUserId || null]);
      await client.query('UPDATE documents SET responsible_person=$2, updated_at=NOW() WHERE id=$1', [doc.id, newMember.name]);
      transferredIds.push(inserted.rows[0].id);
    }
    await client.query(
      `INSERT INTO project_responsibility_change_logs
       (project_id,old_user_id,new_user_id,changed_by_user_id,documents_transferred)
       VALUES ($1,$2,$3,$4,$5)`,
      [projectId, oldUserId, newUserId, changedByUserId || null, docs.rowCount]);
    await client.query('COMMIT');
    return { project_id: projectId, old_responsible_person: oldMember.name,
      new_responsible_person: newMember.name, documents_transferred: docs.rowCount };
  } catch (error) {
    await client.query('ROLLBACK'); throw error;
  } finally { client.release(); }
}

module.exports = { listAssignableUsers, assignResponsiblePerson, getActiveAssignment, listAssignmentsForProject, listProjectResponsibles, replaceProjectResponsible };
