import express from 'express';
import dotenv from 'dotenv';
import { pool } from './src/db.js';

dotenv.config();
const app = express();

app.use(express.json());

// Ruta de prueba
app.get('/', async (req, res) => {
  const result = await pool.query('SELECT NOW()');
  res.send(`Servidor funcionando ✅ - Hora del servidor: ${result.rows[0].now}`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
});
