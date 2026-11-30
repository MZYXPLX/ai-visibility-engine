// drizzle-kit config. `npm run db:generate` diffs src/db/schema.ts against drizzle/ and writes a new
// SQL migration. Generating needs no database. Migrations are applied by src/db/migrate.ts.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
