# Drizzle Migrations

This project is not deployed yet. Keep one fresh migration baseline instead of adding incremental migrations.

- Change schemas in `packages/meta-store/src/schema/`; never edit generated files here.
- After a schema change, run from the repository root:

```bash
rm -rf packages/meta-store/drizzle/*.sql packages/meta-store/drizzle/meta
pnpm --filter @provon/meta-store db:generate
```

The generated migration must start at `0000`. Recreate affected local development databases instead of writing compatibility migrations.
