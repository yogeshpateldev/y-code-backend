import * as dotenv from "dotenv";
import { initDb } from "../db/postgres.js";

dotenv.config();

async function main() {
  console.log("=========================================");
  console.log("Starting YCode Database Initialization...");
  console.log("=========================================");

  try {
    await initDb();
    console.log("\n✅ Database and all 12 tables initialized successfully!");
    process.exit(0);
  } catch (err: any) {
    console.error("\n❌ Database initialization failed:");
    console.error(err.message || err);
    process.exit(1);
  }
}

main();
