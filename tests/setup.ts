import { config } from "dotenv";

config({ path: ".env.local" });

if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "Tests need SUPABASE_SERVICE_ROLE_KEY in .env.local. The engine suite exercises the real " +
      "database, because that is where the attendance math lives.",
  );
}
