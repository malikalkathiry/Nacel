import pg from 'pg';

export function createPool(connectionString: string, max = 5) {
	const pool = new pg.Pool({
		connectionString,
		max,
		idleTimeoutMillis: 10_000,
		keepAlive: true
	});
	pool.on('error', (error) => console.error('pool', error.message));
	return pool;
}
