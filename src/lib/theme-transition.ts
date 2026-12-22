import { toggleMode } from 'mode-watcher';

export function toggleThemeWithRipple(event?: MouseEvent) {
	if (
		typeof document === 'undefined' ||
		!('startViewTransition' in document) ||
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	) {
		toggleMode();
		return;
	}

	const target = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
	const rect = target?.getBoundingClientRect();
	const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
	const y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
	const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

	const root = document.documentElement;
	root.style.setProperty('--theme-x', `${x}px`);
	root.style.setProperty('--theme-y', `${y}px`);
	root.style.setProperty('--theme-r', `${r}px`);
	root.classList.add('theme-transition');

	const transition = document.startViewTransition(() => {
		toggleMode();
	});
	void transition.finished.finally(() => {
		root.classList.remove('theme-transition');
	});
}
