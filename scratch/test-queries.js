import mysql from "mysql2/promise";
import * as dotenv from "dotenv";

dotenv.config();

async function run() {
  const host = process.env.MYSQL_HOST || "127.0.0.1";
  const port = parseInt(process.env.MYSQL_PORT || "3306", 10);
  const user = process.env.MYSQL_USER || "root";
  const password = process.env.MYSQL_PASSWORD || "";
  const database = process.env.MYSQL_DATABASE || "cip_db";

  console.log(`Connecting to ${database} on ${host}:${port}...`);
  const connection = await mysql.createConnection({ host, port, user, password, database });

  const runQuery = async (label, sql, params = []) => {
    console.log(`\nRunning: ${label}...`);
    const start = Date.now();
    try {
      const [rows] = await connection.execute(sql, params);
      console.log(`✅ Success in ${Date.now() - start}ms:`, rows);
    } catch (err) {
      console.error(`❌ Error in ${Date.now() - start}ms:`, err.message);
    }
  };

  await runQuery("Count Users", "SELECT COUNT(*) as count FROM users");
  await runQuery("Count Repositories", "SELECT COUNT(*) as count FROM repositories");
  await runQuery("Count Nodes", "SELECT COUNT(*) as count FROM nodes");
  await runQuery("Count Edges", "SELECT COUNT(*) as count FROM edges");
  await runQuery("Count Vectors", "SELECT COUNT(*) as count FROM vectors");
  await runQuery("Count Conversations", "SELECT COUNT(*) as count FROM conversations");
  await runQuery("Count Messages", "SELECT COUNT(*) as count FROM messages");
  
  await runQuery("Database Size", `
    SELECT SUM(data_length + index_length) AS size 
    FROM information_schema.TABLES 
    WHERE table_schema = ?
  `, [database]);

  await connection.end();
  console.log("\nFinished database query diagnostics.");
}

run().catch(console.error);
