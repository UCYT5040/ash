export function parseAllowedSlackIds(raw: string | undefined): string[] | null {
	if (!raw) return null;
	const seen = new Set<string>();
	for (const part of raw.split(',')) {
		const trimmed = part.trim();
		if (trimmed) seen.add(trimmed);
	}
	return seen.size > 0 ? [...seen] : null;
}

export function isSlackIdAllowed(
	slackId: string | null | undefined,
	allowedSlackIds: readonly string[] | null | undefined
): boolean {
	if (!allowedSlackIds || allowedSlackIds.length === 0) {
		return true;
	}
	if (typeof slackId !== 'string') {
		return false;
	}
	const trimmed = slackId.trim();
	return trimmed.length > 0 && allowedSlackIds.includes(trimmed);
}
