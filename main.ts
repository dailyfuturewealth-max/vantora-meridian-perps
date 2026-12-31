// Sandbox entrypoint for predicted-perps-week-01 (Node 22, standard library only).
// The grader runs this offline as `node /bot/main.ts`. It copies the signed bind file
// PREDICTED.json from the repository root to /output so the grader can verify it.
// Live trading runs on the Cloudflare Worker in worker/src/index.js, not here.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

type BindFile = {
  handle?: string;
  order?: { client_order_id?: string };
  receipt?: { signature?: string; agent_id?: string };
};

// Read the bind file first so a broken receipt fails loudly instead of being copied silently.
function checkBindFile(path: string): BindFile {
  const bind = JSON.parse(readFileSync(path, 'utf8')) as BindFile;
  const nonce = bind.order?.client_order_id ?? '';
  const signature = bind.receipt?.signature ?? '';
  if (!bind.handle || !/^mf1:[a-z2-7]{40}$/.test(nonce) || signature.length < 32) {
    throw new Error('PREDICTED.json is missing its handle, bind nonce or receipt signature');
  }
  return bind;
}

function main(): number {
  const src = join(BOT_DIR, 'PREDICTED.json');
  const dst = join(OUTPUT_DIR, 'PREDICTED.json');
  const bind = checkBindFile(src);
  mkdirSync(OUTPUT_DIR, { recursive: true });
  copyFileSync(src, dst);
  console.log(`PREDICTED.json copied for @${bind.handle} (order ${bind.receipt?.agent_id ?? 'unknown'})`);
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
