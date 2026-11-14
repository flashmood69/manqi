// Hand-written Kysely table types, kept in sync with the migrations (ARCHITECTURE §6.4).
// Tables are added with the migration that creates them.

export type Database = Record<string, never>;
