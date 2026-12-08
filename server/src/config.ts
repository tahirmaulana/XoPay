import 'dotenv/config';
import { z } from 'zod';

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const schema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL wajib diisi'),
  DATABASE_CA_CERT_PATH: z.string().min(1).default('certs/ca.pem'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET minimal 32 karakter'),
  INDORAX_WITHDRAWAL_API_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32, 'INDORAX_WITHDRAWAL_API_KEY minimal 32 karakter')
      .optional()
  ),
  INDORAX_TREASURY_USERNAME: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{3,32}$/)
    .default('indorax'),
  QR_SIGNING_SECRET: z.string().min(32, 'QR_SIGNING_SECRET minimal 32 karakter'),
  GOOGLE_CLIENT_ID: z.string().min(1, 'GOOGLE_CLIENT_ID wajib diisi'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:8081'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  QR_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  SEED_FIXTURES: booleanFromString
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('Konfigurasi environment tidak valid:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
