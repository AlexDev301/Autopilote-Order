-- Only the retired handoff stage has already received its waybill.
-- No requeue, no change to failed tasks, delivery numbers, or the CRM write queue.
UPDATE "orders"
SET "task_status" = 'COMPLETED',
    "locked_at" = NULL,
    "locked_by" = NULL,
    "claim_token" = NULL,
    "updated_at" = CURRENT_TIMESTAMP
WHERE "task_status" = 'TTN_RECEIVED'
  AND NULLIF(btrim("delivery_number"), '') IS NOT NULL;
