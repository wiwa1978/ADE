-- Stop and drain the previous executor before applying this cutover migration.
-- pg-boss owns its schema; this migration only recovers unfinished domain events.
UPDATE "background_events" AS event
SET status = 'pending', next_attempt_at = now(), locked_at = NULL,
    locked_by = NULL, last_error = NULL, updated_at = now()
WHERE event.status IN ('published', 'publishing')
  AND (
    (event.event_name = 'platform/email.delivery.requested' AND EXISTS (
      SELECT 1 FROM email_deliveries delivery
      WHERE delivery.id::text = event.payload->>'deliveryId' AND delivery.status <> 'sent'
    ))
    OR (event.event_name = 'platform/privacy.export.requested' AND EXISTS (
      SELECT 1 FROM user_data_export_request request
      WHERE request.id::text = event.payload->>'exportId'
        AND request.status IN ('pending', 'failed') AND request.expires_at > now()
    ))
  );