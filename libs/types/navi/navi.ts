/** One passage Navi answered from; `url` is a page on the site when the source has one. */
export interface NaviSource {
	index: number;
	docId: string;
	title: string;
	heading: string;
	url?: string | null;
}

/** One line of `POST /navi/ask`, in this order; a refusal or a ready answer may skip `sources` or `text`. */
export type NaviEvent =
	| { type: 'sources'; sources: NaviSource[] }
	| { type: 'text'; text: string }
	| { type: 'done'; answer: string; refused: boolean; cited: number[]; disclaimer: string }
	| { type: 'error'; message: string };

/** What has arrived so far; `cited`, `refused` and `disclaimer` are known only when `done`. */
export interface NaviReply {
	text: string;
	sources: NaviSource[];
	cited: number[];
	refused: boolean;
	disclaimer: string;
	done: boolean;
}
