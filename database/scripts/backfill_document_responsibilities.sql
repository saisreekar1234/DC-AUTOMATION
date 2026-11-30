
-- Backfill legacy Excel responsible-person text into assignment records.
-- Safe behaviour:
--   * matches only active users who are members of the same project;
--   * requires exactly one matching user;
--   * never overwrites an existing active assignment;
--   * does not deactivate users or project memberships;
--   * starts the 14-day clock NOW because legacy rows have no reliable
--     historical assignment timestamp.
BEGIN;

CREATE TEMP TABLE _dc_responsibility_backfill_matches AS
WITH source_documents AS (
  SELECT
    d.id AS document_id,
    d.project_id,
    lower(
      regexp_replace(
        btrim(split_part(replace(coalesce(d.responsible_person, ''), chr(13), ''), chr(10), 1)),
        '[[:space:]]+',
        ' ',
        'g'
      )
    ) AS person_key
  FROM documents d
  WHERE nullif(btrim(d.responsible_person), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM document_responsibility_assignments a
      WHERE a.document_id = d.id
        AND a.is_active = TRUE
    )
),
candidate_matches AS (
  SELECT
    s.document_id,
    s.project_id,
    u.id AS user_id
  FROM source_documents s
  JOIN project_members pm
    ON pm.project_id = s.project_id
  JOIN users u
    ON u.id = pm.user_id
   AND u.is_active = TRUE
  WHERE s.person_key = lower(
    regexp_replace(btrim(coalesce(u.name, '')), '[[:space:]]+', ' ', 'g')
  )
),
unique_matches AS (
  SELECT
    document_id,
    project_id,
    min(user_id) AS user_id
  FROM candidate_matches
  GROUP BY document_id, project_id
  HAVING count(DISTINCT user_id) = 1
)
SELECT document_id, project_id, user_id
FROM unique_matches;

INSERT INTO project_responsibles (
  project_id, user_id, is_active, activated_at
)
SELECT DISTINCT project_id, user_id, TRUE, NOW()
FROM _dc_responsibility_backfill_matches
ON CONFLICT (project_id, user_id) DO UPDATE
SET is_active = TRUE,
    deactivated_at = NULL,
    activated_at = CASE
      WHEN project_responsibles.is_active = FALSE THEN NOW()
      ELSE project_responsibles.activated_at
    END;

INSERT INTO document_responsibility_assignments (
  document_id, responsible_user_id, assigned_at, is_active
)
SELECT m.document_id, m.user_id, NOW(), TRUE
FROM _dc_responsibility_backfill_matches m
WHERE NOT EXISTS (
  SELECT 1
  FROM document_responsibility_assignments a
  WHERE a.document_id = m.document_id
    AND a.is_active = TRUE
);

COMMIT;

-- Summary: exact, unambiguous assignments created/eligible for creation.
SELECT count(*) AS matched_documents
FROM _dc_responsibility_backfill_matches;

-- Review unmatched Excel names. These require project-member setup or
-- manual mapping; they are intentionally not assigned by guesswork.
SELECT
  d.project_id,
  d.responsible_person,
  count(*) AS document_count
FROM documents d
WHERE nullif(btrim(d.responsible_person), '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM document_responsibility_assignments a
    WHERE a.document_id = d.id
      AND a.is_active = TRUE
  )
GROUP BY d.project_id, d.responsible_person
ORDER BY d.project_id, document_count DESC, d.responsible_person;

DROP TABLE _dc_responsibility_backfill_matches;
