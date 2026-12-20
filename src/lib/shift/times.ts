export const clockPattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export const clock = (value: string) => value.slice(0, 5);

export const crossesMidnight = (start: string, end: string) => clock(end) < clock(start);

export function clockMinutes(value: string) {
	const [hours, minutes] = clock(value).split(':').map(Number);
	return hours * 60 + minutes;
}

export const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const dayMs = 86_400_000;

export const isRealDate = (value: string) => {
	const parsed = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
};

export const dayNumber = (value: string) => Math.round(Date.parse(`${value}T00:00:00Z`) / dayMs);

export type ShiftSpan = { workDate: string; startTime: string; endTime: string };

export function spanInMinutes(span: ShiftSpan, origin: string) {
	const start =
		(dayNumber(span.workDate) - dayNumber(origin)) * 1440 + clockMinutes(span.startTime);
	const length = (clockMinutes(span.endTime) - clockMinutes(span.startTime) + 1440) % 1440;
	return { start, end: start + length };
}

export function shiftsOverlap(a: ShiftSpan, b: ShiftSpan) {
	const first = spanInMinutes(a, a.workDate);
	const second = spanInMinutes(b, a.workDate);
	return first.start < second.end && second.start < first.end;
}

export function monthBounds(month: string) {
	const [year, number] = month.split('-').map(Number);
	const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
	const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
	return { first: `${month}-01`, nextFirst: `${next}-01`, lastDay };
}

export function shiftMonth(month: string, delta: number) {
	const [year, number] = month.split('-').map(Number);
	const moved = new Date(Date.UTC(year, number - 1 + delta, 1));
	return `${moved.getUTCFullYear()}-${String(moved.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function shiftDate(value: string, delta: number) {
	return new Date(Date.parse(`${value}T00:00:00Z`) + delta * dayMs).toISOString().slice(0, 10);
}

export const monthLabel = (month: string) =>
	new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
		new Date(`${month}-01T00:00:00Z`)
	);

export const dateLabel = (value: string) =>
	new Intl.DateTimeFormat('id-ID', {
		weekday: 'long',
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(`${value}T00:00:00Z`));
