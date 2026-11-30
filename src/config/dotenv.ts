/**
 * Loads `.env` from the working directory into process.env when the file exists, using Node's
 * built-in loader (no dependency). Variables already set in the environment win, so Docker,
 * CI or a shell export always override the file. In Docker the file is not in the image;
 * docker compose passes it with `env_file` instead.
 */
import { existsSync } from 'node:fs';

export function loadDotEnvIfPresent(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
