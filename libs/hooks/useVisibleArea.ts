import { RefObject, useEffect, useState } from 'react';

export interface VisibleArea {
	top: number;
	height: number;
}

/**
 * The part of a full-screen panel the on-screen keyboard leaves free. Phones do not shrink a
 * `position: fixed; height: 100%` box when the keyboard opens — it only covers the box — so the
 * panel follows `window.visualViewport` instead. `null` = use the plain CSS height (old browsers,
 * and while the user is pinch-zoomed, when the visual viewport is not the keyboard's doing).
 * `ref` is the panel; its parent fills the screen.
 */
const useVisibleArea = (ref: RefObject<HTMLElement>): VisibleArea | null => {
	const [area, setArea] = useState<VisibleArea | null>(null);

	/** LIFECYCLES **/
	useEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const update = () => {
			const screen = ref.current?.parentElement?.clientHeight ?? 0;
			if (!screen || Math.abs(viewport.scale - 1) > 0.01) {
				setArea(null);
				return;
			}
			const height = Math.min(Math.round(viewport.height), screen);
			// iOS can keep an old offset after the keyboard closes: never push the panel off the screen.
			const top = Math.max(0, Math.min(Math.round(viewport.offsetTop), screen - height));
			setArea((current) => (current?.top === top && current.height === height ? current : { top, height }));
		};
		update();
		viewport.addEventListener('resize', update);
		viewport.addEventListener('scroll', update);
		window.addEventListener('resize', update);
		return () => {
			viewport.removeEventListener('resize', update);
			viewport.removeEventListener('scroll', update);
			window.removeEventListener('resize', update);
		};
	}, [ref]);

	return area;
};

export default useVisibleArea;
