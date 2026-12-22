import type { StudioScene } from './scene.ts';

export const MAX_STUDIO_HISTORY = 40;

export type StudioHistoryState = {
	entries: StudioScene[];
	index: number;
	dirty: boolean;
	posterId: string;
	syncedVersion: number;
	ownVersion: number | null;
	editSeq: number;
};

export function createHistoryState(
	posterId: string,
	version: number,
	initialScene: StudioScene
): StudioHistoryState {
	const snap = structuredClone(initialScene);
	return {
		entries: [snap],
		index: 0,
		dirty: false,
		posterId,
		syncedVersion: version,
		ownVersion: null,
		editSeq: 0
	};
}

export function pushHistoryScene(
	state: StudioHistoryState,
	nextScene: StudioScene
): { state: StudioHistoryState; scene: StudioScene } {
	const snap = structuredClone(nextScene);
	const entries = [...state.entries.slice(0, state.index + 1), snap].slice(-MAX_STUDIO_HISTORY);
	return {
		state: {
			...state,
			entries,
			index: entries.length - 1,
			dirty: true,
			editSeq: state.editSeq + 1
		},
		scene: structuredClone(snap)
	};
}

export function replaceTopHistoryScene(
	state: StudioHistoryState,
	nextScene: StudioScene
): { state: StudioHistoryState; scene: StudioScene } {
	const snap = structuredClone(nextScene);
	const entries = [...state.entries.slice(0, state.index), snap];
	return {
		state: {
			...state,
			entries,
			index: entries.length - 1,
			dirty: true,
			editSeq: state.editSeq + 1
		},
		scene: structuredClone(snap)
	};
}

export function stepUndo(
	state: StudioHistoryState
): { state: StudioHistoryState; scene: StudioScene } | null {
	if (state.index <= 0) return null;
	const index = state.index - 1;
	return {
		state: { ...state, index, dirty: true, editSeq: state.editSeq + 1 },
		scene: structuredClone(state.entries[index])
	};
}

export function stepRedo(
	state: StudioHistoryState
): { state: StudioHistoryState; scene: StudioScene } | null {
	if (state.index >= state.entries.length - 1) return null;
	const index = state.index + 1;
	return {
		state: { ...state, index, dirty: true, editSeq: state.editSeq + 1 },
		scene: structuredClone(state.entries[index])
	};
}

export function markTitleDirty(state: StudioHistoryState): StudioHistoryState {
	return { ...state, dirty: true, editSeq: state.editSeq + 1 };
}

export function markOwnSave(
	state: StudioHistoryState,
	newVersion: number,
	sentEditSeq?: number
): StudioHistoryState {
	const unchanged = sentEditSeq === undefined || state.editSeq === sentEditSeq;
	return { ...state, dirty: unchanged ? false : true, ownVersion: newVersion };
}

export function markOwnVersionBump(
	state: StudioHistoryState,
	newVersion: number
): StudioHistoryState {
	return { ...state, ownVersion: newVersion };
}

export function syncServerPoster(
	state: StudioHistoryState,
	posterId: string,
	serverVersion: number,
	serverScene: StudioScene
): {
	kind:
		| 'unchanged'
		| 'own_update'
		| 'version_only'
		| 'switched_poster'
		| 'external_change'
		| 'external_while_editing';
	state: StudioHistoryState;
	scene?: StudioScene;
} {
	if (posterId !== state.posterId) {
		const next = createHistoryState(posterId, serverVersion, serverScene);
		return { kind: 'switched_poster', state: next, scene: structuredClone(next.entries[0]) };
	}
	if (serverVersion === state.syncedVersion) {
		return { kind: 'unchanged', state };
	}
	if (state.ownVersion !== null && serverVersion === state.ownVersion) {
		return {
			kind: 'own_update',
			state: { ...state, syncedVersion: serverVersion, ownVersion: null }
		};
	}
	if (JSON.stringify(state.entries[state.index]) === JSON.stringify(serverScene)) {
		return {
			kind: 'version_only',
			state: { ...state, syncedVersion: serverVersion, ownVersion: null }
		};
	}
	if (state.dirty) return { kind: 'external_while_editing', state };
	const next = createHistoryState(posterId, serverVersion, serverScene);
	return { kind: 'external_change', state: next, scene: structuredClone(next.entries[0]) };
}
