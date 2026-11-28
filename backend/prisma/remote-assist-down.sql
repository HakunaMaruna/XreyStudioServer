-- Reversible down migration for remote assist (PostgreSQL).
DROP TABLE IF EXISTS "RemoteAssistMessage";
DROP TABLE IF EXISTS "RemoteAssistRequest";
DROP TABLE IF EXISTS "RemoteAssistSession";
