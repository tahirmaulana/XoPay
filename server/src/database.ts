import fs from 'node:fs';
import path from 'node:path';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { config } from './config';

const caPath = path.resolve(process.cwd(), config.DATABASE_CA_CERT_PATH);

if (!fs.existsSync(caPath)) {
  throw new Error(
    `Aiven CA certificate tidak ditemukan: ${caPath}. ` +
    'Unduh CA certificate dari Aiven dan simpan sesuai DATABASE_CA_CERT_PATH.'
  );
}

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  ssl: {
    ca: fs.readFileSync(caPath, 'utf8'),
    rejectUnauthorized: true
  },
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000
});

export async function query<T extends QueryResultRow>(
  text: string,
  values: unknown[] = []
) {
  return pool.query<T>(text, values);
}

export async function transaction<T>(
  operation: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
