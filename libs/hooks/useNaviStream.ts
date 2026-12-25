import { useCallback, useEffect, useRef, useState } from 'react';
import { getJwtToken, refreshAccessToken } from '../auth';
import { ClientMessages, REACT_APP_API_URL } from '../config';
import { NaviEvent, NaviReply } from '../types/navi/navi';

const EMPTY_REPLY: NaviReply = { text: '', sources: [], cited: [], refused: false, disclaimer: '', done: false };

/** One event of the stream → the reply so far. `done` brings the whole checked answer: it replaces the pieces. */
const withEvent = (reply: NaviReply, event: NaviEvent): NaviReply => {
	switch (event.type) {
		case 'sources':
			return { ...reply, sources: event.sources };
		case 'text':
			return { ...reply, text: reply.text + event.text };
		case 'done':
			return {
				...reply,
				text: event.answer,
				cited: event.cited,
				refused: event.refused,
				disclaimer: event.disclaimer,
				done: true,
			};
		default:
			return reply;
	}
};

/**
 * Navi's answer while it is being written: `POST /navi/ask` sends one JSON object per line. `fetch`,
 * not Apollo (a query has one response) and not EventSource (it can send neither a body nor a token).
 * An expired access token is refreshed once and the question sent again — the Apollo error link's rule.
 * A new question, or leaving the page, aborts the running one; the API then stops the model too.
 */
const useNaviStream = () => {
	const [reply, setReply] = useState<NaviReply | null>(null);
	const [loading, setLoading] = useState<boolean>(false);
	const running = useRef<AbortController | null>(null);

	useEffect(() => () => running.current?.abort(), []);

	const send = (question: string, signal: AbortSignal): Promise<Response> =>
		fetch(`${REACT_APP_API_URL}/navi/ask`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getJwtToken()}` },
			credentials: 'include',
			body: JSON.stringify({ question }),
			signal,
		});

	/** Throws the message to show. Resolves quietly when a newer question took over. */
	const ask = useCallback(async (question: string): Promise<void> => {
		running.current?.abort();
		const controller = new AbortController();
		running.current = controller;
		const { signal } = controller;
		setReply(null);
		setLoading(true);

		try {
			let response = await send(question, signal);
			if (response.status === 401 && (await refreshAccessToken())) response = await send(question, signal);
			if (!response.ok || !response.body) {
				const body = await response.json().catch(() => ({}));
				const message = Array.isArray(body?.message) ? body.message[0] : body?.message;
				throw new Error(message ?? ClientMessages.NAVI_UNAVAILABLE);
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let rest = '';
			let current = EMPTY_REPLY;
			while (!current.done) {
				const { value, done } = await reader.read();
				if (done) throw new Error(ClientMessages.NAVI_UNAVAILABLE);
				// A chunk can end inside a line, or inside a Cyrillic letter: `stream` keeps the half letter.
				rest += decoder.decode(value, { stream: true });
				const lines = rest.split('\n');
				rest = lines.pop() ?? '';
				for (const line of lines) {
					if (!line.trim()) continue;
					const event: NaviEvent = JSON.parse(line);
					if (event.type === 'error') throw new Error(event.message);
					current = withEvent(current, event);
				}
				if (signal.aborted) return;
				setReply(current);
			}
		} catch (err) {
			if (signal.aborted) return;
			// Half an answer is not an answer: the alert replaces it.
			setReply(null);
			// fetch's own "Failed to fetch" and a broken line are no text for a patient.
			throw err instanceof TypeError || err instanceof SyntaxError ? new Error(ClientMessages.NAVI_UNAVAILABLE) : err;
		} finally {
			if (running.current === controller) setLoading(false);
		}
	}, []);

	return { ask, reply, loading };
};

export default useNaviStream;
