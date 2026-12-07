import { migrate, postgres } from "./index.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to your Postgres connection string.");
  process.exit(1);
}
const db = postgres(url);
await migrate(db);
await db.close();
console.log("Schema is up to date.");
