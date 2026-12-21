import { Pool, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import * as schema from './schema';
import ws from 'ws';

// Neon's serverless driver needs a WebSocket implementation in Node.js.
neonConfig.webSocketConstructor = ws;

const connectionString = process.env.DATABASE_URL;

// Fail fast: without a connection string no request can work.
if (!connectionString) {
    throw new Error("DATABASE_URL is not defined. Set it in .env.local (local) or in the Vercel project settings.");
}

// WebSocket Pool, so interactive transactions and SELECT ... FOR UPDATE work.
const pool = new Pool({ connectionString });

export const db = drizzle(pool, { schema });

// The executor that db.transaction() passes to its callback
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
