import type pg from 'pg';
import { config } from '../config';
import { createPool } from './pool';

let pool: pg.Pool | undefined;

export function getPool() {
	pool ??= createPool(config.databaseUrl);
	return pool;
}
