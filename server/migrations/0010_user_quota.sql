-- A storage quota of a user's own, set by an admin (src/users.ts setQuota).
-- NULL: the server's default (USER_QUOTA_BYTES), also for every user that
-- exists now. The upload's commit reads it in the same statement as the
-- usage counters (src/batches.ts).
--
-- Backward compatible with the Worker of migration 0009, which keeps serving
-- for a while on this schema (and again after a rollback): the column is
-- nullable and that Worker neither reads nor writes it. It applies the
-- default to every user, and the quotas set here apply again after the next
-- deploy.

ALTER TABLE users ADD COLUMN quota_bytes INTEGER CHECK (quota_bytes IS NULL OR quota_bytes > 0);
