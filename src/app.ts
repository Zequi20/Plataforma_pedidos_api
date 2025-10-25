import express, { Request, Response } from 'express';
import { pool } from './db.js';

const app = express();

app.use(express.json());

app.get('/', async (_req: Request, res: Response) => {
  try {
    const result = await pool.query<{ now: string }>('SELECT NOW()');
    res.send(`Servidor funcionando - Hora del servidor: ${result.rows[0].now}`);
  } catch (error) {
    console.error('Error al consultar la base de datos:', error);
    res.status(500).json({ message: 'Error al consultar la base de datos' });
  }
});

export { app };
