import { useLayoutEffect } from 'react';

/** The only parts of the panel a finger may scroll. */
const SCROLLERS = '.assistant-list, .assistant-gate, textarea';

/**
 * Holds the page still under a full-screen phone panel. MUI's `overflow: hidden` on <body> is not
 * enough on iOS: with the keyboard open Safari still drags the page, and shows it through the
 * glass bar above the keys. So while `locked` the body is fixed at its scroll position, the page
 * is hidden (`body.page-locked`), and a drag outside the panel's own lists does nothing.
 * Client-only (useLayoutEffect): call it from a component that never renders on the server.
 */
const usePageLock = (locked: boolean) => {
	/** LIFECYCLES **/
	useLayoutEffect(() => {
		if (!locked) return;
		const { body } = document;
		const { position, top, left, right } = body.style;
		const scrollY = window.scrollY;
		const page = window.location.pathname + window.location.search;

		const touchHandler = (event: TouchEvent) => {
			// Two fingers = pinch zoom: never blocked.
			if (event.touches.length > 1 || !event.cancelable) return;
			const scroller = event.target instanceof Element ? event.target.closest(SCROLLERS) : null;
			if (!scroller || scroller.scrollHeight <= scroller.clientHeight) event.preventDefault();
		};

		Object.assign(body.style, { position: 'fixed', top: `-${scrollY}px`, left: '0', right: '0' });
		body.classList.add('page-locked');
		document.addEventListener('touchmove', touchHandler, { passive: false });
		return () => {
			document.removeEventListener('touchmove', touchHandler);
			body.classList.remove('page-locked');
			Object.assign(body.style, { position, top, left, right });
			// The browser's Back may have changed the page under the panel: that one starts at its top.
			if (window.location.pathname + window.location.search === page) window.scrollTo(0, scrollY);
		};
	}, [locked]);
};

export default usePageLock;
