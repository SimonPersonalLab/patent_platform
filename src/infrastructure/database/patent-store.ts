import { Pool, type PoolConfig } from "pg";

// 连接 patent_etl 库(中国专利 ETL)
const poolConfig: PoolConfig = {
  connectionTimeoutMillis: 10000,
  host: process.env.CNIPA_PG_HOST,
  port: parseInt(process.env.CNIPA_PG_PORT || "5432", 10),
  user: process.env.CNIPA_PG_USER,
  password: process.env.CNIPA_PG_PASSWORD,
  database: process.env.CNIPA_PG_DB,
};

let pool: Pool | null = null;

export function getPatentPool(): Pool {
  if (!pool) pool = new Pool(poolConfig);
  return pool;
}
