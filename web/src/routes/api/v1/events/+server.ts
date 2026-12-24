import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getDb } from '#lib/server/db';
import { eventHub, formatSseMessage } from '#lib/server/events';

const HEARTBEAT_MS = 15_000;

export const GET: RequestHandler = async ({ request, url }) => {
	const db = await getDb();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const programSlug = url.searchParams.get('program')?.trim() || undefined;
	const projectId = url.searchParams.get('project')?.trim() || undefined;

	const encoder = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const sendRaw = (chunk: string) => {
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					cleanup();
				}
			};

			const unsubscribe = eventHub.subscribe({ programSlug, projectId }, (event) => {
				sendRaw(formatSseMessage(event));
			});

			sendRaw(
				formatSseMessage({
					event: 'heartbeat',
					data: { serverTime: new Date().toISOString() }
				})
			);

			const timer = setInterval(() => {
				sendRaw(
					formatSseMessage({
						event: 'heartbeat',
						data: { serverTime: new Date().toISOString() }
					})
				);
			}, HEARTBEAT_MS);

			cleanup = () => {
				clearInterval(timer);
				unsubscribe();
			};

			request.signal.addEventListener('abort', cleanup, { once: true });
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache, no-transform',
			connection: 'keep-alive'
		}
	});
};
