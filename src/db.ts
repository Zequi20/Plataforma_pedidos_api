import dotenv from 'dotenv';
import { Pool, PoolConfig } from 'pg';

dotenv.config();

type RequiredEnv = 'PGHOST' | 'PGDATABASE' | 'PGUSER' | 'PGPASSWORD';

const getRequiredEnv = (key: RequiredEnv): string => {
  const value = process.env[key];
  if (value === undefined || value.length === 0) {
    throw new Error(`Falta la variable de entorno requerida: ${key}`);
  }
  return value;
};

const buildPoolConfig = (): PoolConfig => {
  const port = process.env.PGPORT ? Number(process.env.PGPORT) : undefined;

  return {
    host: getRequiredEnv('PGHOST'),
    port,
    database: getRequiredEnv('PGDATABASE'),
    user: getRequiredEnv('PGUSER'),
    password: getRequiredEnv('PGPASSWORD'),
    ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
  };
};

export const pool = new Pool(buildPoolConfig());

void (async () => {
  try {
    const res = await pool.query<{ now: string }>('SELECT NOW()');
    console.log('Conectado a PostgreSQL:', res.rows[0].now);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Error al conectar a la base de datos:', message);
  }
})();
