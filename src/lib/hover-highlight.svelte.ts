export class HoverHighlight {
	pill = $state<HTMLElement | null>(null);
	box = $state({ left: 0, top: 0, width: 0, height: 0, visible: false });

	move = (event: Event) => {
		const target = event.currentTarget;
		const container = this.pill?.offsetParent;
		if (!(container instanceof HTMLElement) || !(target instanceof HTMLElement)) return;
		const outer = container.getBoundingClientRect();
		const inner = target.getBoundingClientRect();
		this.box = {
			left: inner.left - outer.left - container.clientLeft + container.scrollLeft,
			top: inner.top - outer.top - container.clientTop + container.scrollTop,
			width: inner.width,
			height: inner.height,
			visible: true
		};
	};

	hide = () => {
		this.box = { ...this.box, visible: false };
	};

	style = () =>
		`width:${this.box.width}px;height:${this.box.height}px;transform:translate(${this.box.left}px,${this.box.top}px);opacity:${this.box.visible ? 1 : 0}`;
}
