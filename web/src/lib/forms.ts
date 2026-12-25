import { applyAction, deserialize } from '$app/forms';
import { invalidateAll } from '$app/navigation';

/**
 * Posts a sanitized FormData payload to a SvelteKit form action after async
 * browser-to-local-daemon calls complete, preserving standard redirects,
 * validation errors, and layout invalidation.
 */
export async function submitEnhancedAction(
	actionUrl: string | URL,
	formData: FormData
): Promise<{ type: string; data?: Record<string, unknown> }> {
	const response = await fetch(actionUrl, {
		method: 'POST',
		body: formData,
		headers: {
			'x-sveltekit-action': 'true'
		}
	});
	const result = deserialize(await response.text());
	if (result.type === 'success' || result.type === 'redirect') {
		await invalidateAll();
	}
	await applyAction(result);
	return {
		type: result.type,
		data:
			result.type === 'failure' || result.type === 'success'
				? (result.data as Record<string, unknown> | undefined)
				: undefined
	};
}
