import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// `.env` of the working directory. A variable set outside the file wins, as with Node's own loader. The LLM settings
// follow the file: each time it is read, what it now says replaces what it said before, so a new key works without
// restarting the server. Everything else (the database, the sign-in) is read once, at the start of the process.

const FOLLOWS_FILE = /^LLM_/;

export function envReader(file: string, env: NodeJS.ProcessEnv): () => void {
  /** What the file gave the last time it was read. */
  const given = new Map<string, string>();
  return () => {
    const values = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
    const ours = (name: string) => FOLLOWS_FILE.test(name) && given.has(name) && env[name] === given.get(name);
    for (const name of [...given.keys()]) {
      if (values[name] === undefined && ours(name)) {
        delete env[name];
        given.delete(name);
      }
    }
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined || (env[name] !== undefined && !ours(name))) continue;
      env[name] = value;
      given.set(name, value);
    }
  };
}

/** Reads `.env` into the environment of this process. Child processes started afterwards inherit it. */
export const readEnvFile = envReader('.env', process.env);
