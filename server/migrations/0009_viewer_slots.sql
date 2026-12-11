-- Re-pairing the same browser tab replaces its previous viewer instead of
-- taking another of the user's 5 viewer slots (docs/design/browser-pairing-v1.md,
-- 「同じタブの再登録」; src/viewer-pairings.ts).
--
-- The browser draws a random secret R per attempt and sends
-- slot_hash = SHA-256("ashidori viewer slot v1" ‖ R) when it creates the
-- attempt, and the R of its previous registration (from sessionStorage,
-- which lasts as long as the tab) as `replaces`. The server stores only
-- hashes. The activation copies slot_hash to the new viewer, leaves the
-- user's viewers whose slot_hash equals replaces_hash out of the count, and
-- revokes them in the same transaction.
--
-- Backward compatible with the Worker of migration 0008, which keeps serving
-- for a while on this schema (and again after a rollback): the columns are
-- nullable and that Worker neither reads nor writes them. Its activations
-- leave slot_hash NULL, so those viewers are never replaced and always
-- count, as before.

ALTER TABLE viewer_pairings ADD COLUMN slot_hash TEXT;
ALTER TABLE viewer_pairings ADD COLUMN replaces_hash TEXT;
ALTER TABLE devices ADD COLUMN slot_hash TEXT;
CREATE INDEX devices_viewer_slots ON devices (user_id, slot_hash) WHERE kind = 'viewer' AND slot_hash IS NOT NULL;
