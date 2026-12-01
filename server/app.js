import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import mongoose from 'mongoose';
import mongoSanitize from 'express-mongo-sanitize';
import rateLimit from 'express-rate-limit';

import env from './config/env.js';
import connectDB from './config/db.js';
import apiRoutes from './routes/index.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: false }));
// CLIENT_URL may list several sites, comma-separated (e.g. the Vercel site plus localhost).
const allowedOrigins = env.clientUrl.split(',').map((u) => u.trim().replace(/\/$/, '')).filter(Boolean);
app.use(cors({ origin: allowedOrigins.length > 1 ? allowedOrigins : allowedOrigins[0], credentials: true }));
app.use(compression());
// Report exports carry chart images rendered in the browser, so that one route accepts a larger body.
const jsonDefault = express.json({ limit: '2mb' });
const jsonLarge = express.json({ limit: '12mb' });
app.use((req, res, next) => (req.path === '/api/reports/advanced/export' ? jsonLarge : jsonDefault)(req, res, next));
app.use(express.urlencoded({ extended: true }));
app.use(mongoSanitize());
if (env.nodeEnv !== 'test') app.use(morgan(env.nodeEnv === 'development' ? 'dev' : 'combined'));

const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false });
app.use('/api', apiLimiter);
// API responses carry business data tied to a login: never let the browser or a proxy keep a copy,
// so nothing can be shown again from cache after logout.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use('/uploads', express.static(path.join(__dirname, env.uploadDir)));

// Reports whether the API is up and whether MongoDB Atlas is connected (tries to connect if not).
app.get('/api/health', async (req, res) => {
  let database = 'connected';
  let dbError;
  try {
    await connectDB();
  } catch (err) {
    database = 'disconnected';
    dbError = err.message;
  }
  res.json({ success: true, status: 'ok', env: env.nodeEnv, database, dbName: mongoose.connection.name || undefined, dbError });
});

// Ensure the database is connected before any API route runs.
app.use('/api', async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});
app.use('/api', apiRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
