import pg from 'pg';

export function createPool(connectionString: string, max = 5) {
	return new pg.Pool({ connectionString, max });
}
