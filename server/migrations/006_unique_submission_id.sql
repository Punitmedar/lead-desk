-- Ensure each client submission_id can only create one lead.
-- NULL submission_id values remain allowed for API clients that omit it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
  ON leads(submission_id)
  WHERE submission_id IS NOT NULL;
