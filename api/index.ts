import { createApiApp } from '../src/server/app.ts';

// Vercel Node.js serverless function entry point (no app.listen()).
const app = createApiApp();

export default app;
