-- Keep existing expiry timestamps so the previous backend can still authorize their sessions.
ALTER TABLE "sessions" ALTER COLUMN "expires_at" DROP NOT NULL;
