import pkg from 'pg';
import dotenv from 'dotenv';
dotenv.config();

const { Pool } = pkg;

export const pool = new Pool({
  host: process.env.PGHOST,
  port: process.env.PGPORT,
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  ssl: {
    rejectUnauthorized: false, // importante para Supabase
  },
});

// Verificamos la conexión
(async () => {
  try {
    const res = await pool.query('SELECT NOW()');
    console.log('🟢 Conectado a PostgreSQL:', res.rows[0].now);
  } catch (err) {
    console.error('🔴 Error al conectar a la base de datos:', err.message);
  }
})();
