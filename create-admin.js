import mysql from "mysql2/promise";
import * as dotenv from "dotenv";
import * as crypto from "crypto";

dotenv.config();

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}.${derivedKey.toString("hex")}`);
    });
  });
}

async function run() {
  const email = process.argv[2];
  const password = process.argv[3];
  const name = process.argv[4] || "Admin User";

  if (!email || !password) {
    console.log("\n❌ Error: Missing arguments.");
    console.log("Usage: node create-admin.js <email> <password> [name]");
    console.log("Example: node create-admin.js admin@ycode.dev mySecretPassword123\n");
    process.exit(1);
  }

  const host = process.env.MYSQL_HOST || "127.0.0.1";
  const port = parseInt(process.env.MYSQL_PORT || "3306", 10);
  const user = process.env.MYSQL_USER || "root";
  const passwordDb = process.env.MYSQL_PASSWORD || "";
  const database = process.env.MYSQL_DATABASE || "cip_db";

  console.log(`Connecting to database ${database} on ${host}:${port}...`);

  let connection;
  try {
    const connectionConfig = { host, port, user, password: passwordDb, database };
    if (process.env.MYSQL_SSL === "true" || (host !== "127.0.0.1" && host !== "localhost")) {
      connectionConfig.ssl = { rejectUnauthorized: false };
    }
    connection = await mysql.createConnection(connectionConfig);
  } catch (err) {
    console.error("❌ Failed to connect to MySQL database:", err.message);
    process.exit(1);
  }

  try {
    const passwordHash = await hashPassword(password);
    
    // Check if user already exists
    const [rows] = await connection.execute("SELECT id, role FROM users WHERE email = ?", [email.toLowerCase()]);
    
    if (rows.length > 0) {
      // Update existing user
      await connection.execute(
        "UPDATE users SET passwordHash = ?, role = 'admin' WHERE email = ?",
        [passwordHash, email.toLowerCase()]
      );
      console.log(`\n✅ Success: Existing user "${email}" updated to role "admin" with the new password!`);
    } else {
      // Create a brand new admin user
      const userId = "usr_" + Math.random().toString(36).substring(2, 11);
      const createdAt = new Date().toISOString();
      await connection.execute(
        "INSERT INTO users (id, name, email, passwordHash, role, createdAt) VALUES (?, ?, ?, ?, ?, ?)",
        [userId, name, email.toLowerCase(), passwordHash, "admin", createdAt]
      );
      console.log(`\n✅ Success: Created a new admin user!`);
      console.log(`Name:     ${name}`);
      console.log(`Email:    ${email}`);
      console.log(`Password: ${password}`);
    }
  } catch (err) {
    console.error("❌ Error executing database operations:", err.message);
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

run();
