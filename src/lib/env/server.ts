import 'server-only';
import { readEnv } from './schema';

export const env = readEnv(process.env);
