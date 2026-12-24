import { error } from '@sveltejs/kit';
import { findCsvTemplate } from '#lib/csv-templates.js';
import type { RequestHandler } from './$types';

const excelBom = '\u{FEFF}';

export const GET: RequestHandler = ({ params }) => {
	const template = findCsvTemplate(params.nama);
	if (!template) error(404, 'Template tidak ditemukan');
	return new Response(excelBom + template.csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${template.fileName}"`
		}
	});
};
