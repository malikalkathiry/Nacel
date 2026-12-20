export const clockPattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export const clock = (value: string) => value.slice(0, 5);

export const crossesMidnight = (start: string, end: string) => clock(end) < clock(start);

export function clockMinutes(value: string) {
	const [hours, minutes] = clock(value).split(':').map(Number);
	return hours * 60 + minutes;
}
