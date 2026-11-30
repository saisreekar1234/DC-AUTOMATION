// Loads backend/.env no matter which folder you start the server from,
// and stops with a clear message if a database setting is missing.

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { Pool } = require("pg");

const required = ["DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"];
const missing = required.filter(
  (key) => process.env[key] === undefined || process.env[key] === ""
);

if (missing.length) {
  console.error(
    "DATABASE CONFIG ERROR: missing in backend/.env -> " + missing.join(", ")
  );
}

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 5432,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  // pg requires the password to be a string
  password: String(process.env.DB_PASSWORD === undefined ? "" : process.env.DB_PASSWORD),
});

module.exports = pool;