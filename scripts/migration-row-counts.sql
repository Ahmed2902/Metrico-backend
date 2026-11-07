-- Run with psql against a frozen source, then the target before starting application writers.
-- Only counts and table names are returned; no row contents or credentials.
SELECT string_agg(
  format('SELECT %L AS table_name, count(*)::bigint AS rows FROM %I.%I',
    schemaname || '.' || tablename, schemaname, tablename),
  ' UNION ALL ' ORDER BY tablename
) || ' ORDER BY table_name'
FROM pg_tables
WHERE schemaname = 'public'
\gexec
