import { SseEventSchema, type SseEvent } from '@ash/shared';

export interface SseFilter {
	programSlug?: string;
	projectId?: string;
}

interface Subscriber {
	filter: SseFilter;
	send: (event: SseEvent) => void;
}

function eventMatchesFilter(event: SseEvent, filter: SseFilter): boolean {
	if (!filter.programSlug && !filter.projectId) return true;
	if (event.event === 'heartbeat') return true;

	let programSlug: string | undefined;
	let projectId: string | undefined;

	if (event.event === 'audit.saved') {
		programSlug = event.data.bundle.programSlug;
		projectId = event.data.bundle.projectId;
	} else if (event.event === 'transcript.entry') {
		// Transcript entries don't carry program/project directly; broadcast to unscoped listeners only.
		return !filter.programSlug && !filter.projectId;
	} else {
		programSlug = event.data.programSlug;
		projectId = event.data.projectId;
	}

	if (filter.programSlug && programSlug !== filter.programSlug) return false;
	if (filter.projectId && projectId !== filter.projectId) return false;
	return true;
}

export class EventHub {
	private readonly subscribers = new Set<Subscriber>();

	subscribe(filter: SseFilter, send: (event: SseEvent) => void): () => void {
		const sub: Subscriber = { filter, send };
		this.subscribers.add(sub);
		return () => {
			this.subscribers.delete(sub);
		};
	}

	publish(event: SseEvent): void {
		const validated = SseEventSchema.parse(event);
		for (const sub of this.subscribers) {
			if (!eventMatchesFilter(validated, sub.filter)) continue;
			try {
				sub.send(validated);
			} catch {
				this.subscribers.delete(sub);
			}
		}
	}

	get size(): number {
		return this.subscribers.size;
	}
}

export const eventHub = new EventHub();

export function formatSseMessage(event: SseEvent): string {
	return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}
