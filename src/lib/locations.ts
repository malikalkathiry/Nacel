export type LocationNode = { id: string; name: string; parentId: string | null };

export function locationPaths(locations: LocationNode[]) {
	const byId = new Map(locations.map((location) => [location.id, location]));
	const path = (id: string): string => {
		const location = byId.get(id);
		if (!location) return '';
		return location.parentId ? `${path(location.parentId)} › ${location.name}` : location.name;
	};
	return new Map(locations.map((location) => [location.id, path(location.id)]));
}
