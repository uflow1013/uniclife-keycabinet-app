-- An earlier release candidate stored persistent sessions with a null expiry.
UPDATE "sessions"
SET "expires_at" = 'infinity'::timestamptz
WHERE "expires_at" IS NULL;
