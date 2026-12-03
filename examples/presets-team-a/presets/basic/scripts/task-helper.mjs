// Prints the instruction files that are still in progress.
import { readdirSync } from 'node:fs';

const dir = process.env.HARNESS_INSTRUCTIONS_DIR ?? 'instructions';
for (const name of readdirSync(dir)) {
  if (/^\d{4}_.+\.md$/.test(name)) console.log(name);
}
